/**
 * Live stock against EmDash's real content store.
 *
 * A real EmDash 1.6 SQLite database (Node's built-in SQLite, in memory),
 * with EmDash's migrations, DashCommerce's products collection from
 * `defineProductsCollection()` (drafts + revisions), EmDash's own plugin
 * content API (`createContentAccessWithWrite`, the one a plugin's
 * `ctx.content` is) and EmDash's plugin storage (`PluginStorageRepository`).
 *
 * The first test pins down the bug: a plugin's `ctx.content.update` on a
 * products entry stages a draft revision and leaves the live row alone.
 */

import { beforeEach, describe, expect, it } from "bun:test";
import { createRequire } from "node:module";
import {
	PluginStorageRepository,
	applySeed,
	createContentAccessWithWrite,
	handleContentCompare,
	handleContentCreate,
	handleContentPublish,
	type PluginContext,
	type SeedFile,
} from "emdash";
import { runMigrations } from "emdash/db";
import { createDialect } from "emdash/db/sqlite";
import { productAfterPublish, productAfterSave } from "../src/hooks/stock";
import { decrementForOrderItem } from "../src/inventory/decrement";
import { restoreForOrderItem } from "../src/inventory/restore";
import { ROLLUP_SETTLE_MS, readStock, readStockDetail, stockTarget } from "../src/inventory/stock";
import { money } from "../src/money";
import { normalizeProductFields } from "../src/products/normalize";
import { findStockDrafts } from "../src/routes/stock-admin";
import { defineProductsCollection } from "../src/seed/products-collection";
import { DASHCOMMERCE_STORAGE } from "../src/storage-collections";
import type { OrderItem } from "../src/types";

// Kysely is EmDash's dependency, not ours: load EmDash's copy.
const { Kysely } = createRequire(import.meta.resolve("emdash"))("kysely") as typeof import("kysely");

type Db = Parameters<typeof runMigrations>[0];

async function freshShop() {
	const db = new Kysely({ dialect: createDialect({ url: ":memory:" }) }) as unknown as Db;
	await runMigrations(db);
	await applySeed(db, {
		version: "1",
		collections: [{ ...defineProductsCollection({ withCategories: false, withTags: false }), taxonomies: [] }],
	} as unknown as SeedFile);

	const created = await handleContentCreate(db, "products", {
		data: {
			title: "Enamel mug",
			type: "simple",
			prices: { KES: { amount: 80000 } },
			sku: "MUG-1",
			manage_stock: true,
			stock_quantity: 25,
			stock_status: "instock",
			backorders: "no",
		},
	});
	if (!created.success) throw new Error(`create failed: ${JSON.stringify(created.error)}`);
	const id = created.data.item.id;
	const published = await handleContentPublish(db, "products", id);
	if (!published.success) throw new Error(`publish failed: ${JSON.stringify(published.error)}`);

	const indexes = DASHCOMMERCE_STORAGE as Record<string, { indexes?: string[] }>;
	const storage = new Proxy(
		{},
		{
			get: (_t, name: string) =>
				new PluginStorageRepository(db, "dashcommerce", name, indexes[name]?.indexes ?? []),
		},
	);
	const ctx = {
		// EmDash's plugin content API, with draft reads as `content:revisions:read` gives.
		content: createContentAccessWithWrite(db, undefined, { revisions: true }),
		storage,
		log: { debug() {}, info() {}, warn() {}, error() {} },
	} as unknown as PluginContext;

	const live = async () => {
		const item = await ctx.content?.get("products", id);
		if (!item) throw new Error("product gone");
		return item as typeof item & { draftRevisionId?: string | null };
	};
	const stock = async () => {
		const fields = normalizeProductFields((await live()).data as Record<string, unknown>);
		return readStock(ctx, stockTarget(id, fields));
	};
	const item = (orderId: string, quantity = 1): OrderItem => ({
		id: `oi_${orderId}`,
		orderId,
		productId: id,
		sku: "MUG-1",
		name: "Enamel mug",
		quantity,
		unitPrice: money("KES", 80000),
		lineSubtotal: money("KES", 80000 * quantity),
		discountAmount: money("KES", 0),
		taxAmount: money("KES", 0),
		total: money("KES", 80000 * quantity),
		isDigital: false,
	});
	return { db, ctx, id, live, stock, item };
}

let shop: Awaited<ReturnType<typeof freshShop>>;
beforeEach(async () => {
	shop = await freshShop();
});

describe("EmDash 1.6 content store (the bug)", () => {
	it("a plugin's content update on a product stages a draft and leaves live stock alone", async () => {
		await shop.ctx.content?.update?.("products", shop.id, { stock_quantity: 24 });
		const live = await shop.live();
		expect(live.data.stock_quantity).toBe(25);
		expect(live.draftRevisionId).toBeTruthy();
	});
});

describe("live stock on the real store", () => {
	it("a paid order lowers live stock, the next order sees it, and no draft is created", async () => {
		await decrementForOrderItem(shop.ctx, shop.item("o1"));
		expect(await shop.stock()).toBe(24);
		await decrementForOrderItem(shop.ctx, shop.item("o2", 2));
		expect(await shop.stock()).toBe(22);

		const live = await shop.live();
		expect(live.draftRevisionId ?? null).toBeNull();
		expect(live.data.stock_quantity).toBe(25);
		const compare = await handleContentCompare(shop.db, "products", shop.id);
		expect(compare.success && compare.data.hasChanges).toBe(false);
	});

	it("two orders paid together both count", async () => {
		await Promise.all([
			decrementForOrderItem(shop.ctx, shop.item("o1")),
			decrementForOrderItem(shop.ctx, shop.item("o2")),
			decrementForOrderItem(shop.ctx, shop.item("o3")),
		]);
		expect(await shop.stock()).toBe(22);
	});

	it("a refund restock puts units back once per call", async () => {
		await decrementForOrderItem(shop.ctx, shop.item("o1", 3));
		await restoreForOrderItem(shop.ctx, { orderItem: shop.item("o1", 3), quantity: 2, reason: "refund" });
		expect(await shop.stock()).toBe(24);
	});

	it("publishing a new stock number resets live stock; a draft save doesn't", async () => {
		await decrementForOrderItem(shop.ctx, shop.item("o1", 5));
		expect(await shop.stock()).toBe(20);

		// Merchant saves a draft with 40: live stock stays 20.
		await shop.ctx.content?.update?.("products", shop.id, { stock_quantity: 40 });
		await productAfterSave(
			{ content: { id: shop.id }, collection: "products", isNew: false },
			shop.ctx,
		);
		expect(await shop.stock()).toBe(20);

		// Merchant publishes it: 40 becomes the new starting stock.
		await new Promise((r) => setTimeout(r, 2));
		const published = await handleContentPublish(shop.db, "products", shop.id);
		if (!published.success) throw new Error("publish failed");
		await productAfterPublish(
			{ content: { ...published.data.item }, collection: "products" },
			shop.ctx,
		);
		expect(await shop.stock()).toBe(40);
		await decrementForOrderItem(shop.ctx, shop.item("o2"));
		expect(await shop.stock()).toBe(39);
	});

	it("the clean-up dry run finds a stock-only draft left by the old stock write", async () => {
		await shop.ctx.content?.update?.("products", shop.id, { stock_quantity: 24 });
		const drafts = await findStockDrafts(shop.ctx);
		expect(drafts).toEqual([
			expect.objectContaining({ productId: shop.id, kind: "stock-only", draftStock: 24, liveStock: 25 }),
		]);
		// Live stock isn't affected by the stale draft.
		expect(await shop.stock()).toBe(25);
	});

	it("the clean-up dry run marks a draft that also holds the merchant's edits as mixed", async () => {
		await shop.ctx.content?.update?.("products", shop.id, { title: "Big enamel mug" });
		await shop.ctx.content?.update?.("products", shop.id, { stock_quantity: 24 });
		const drafts = await findStockDrafts(shop.ctx);
		expect(drafts.map((d) => d.kind)).toEqual(["mixed"]);
	});
});

describe("upgrading a shop whose stock writes became drafts", () => {
	type Ledger = { put(id: string, data: Record<string, unknown>): Promise<void> };
	const ledger = () => (shop.ctx.storage as unknown as { inventory_ledger: Ledger }).inventory_ledger;
	let clock = Date.now() - 3_600_000;
	/** A ledger row as the old code wrote it, a second after the previous one. */
	const row = (id: string, delta: number, newStockLevel: number) => {
		clock += 1000;
		return ledger().put(id, {
			id,
			productId: shop.id,
			delta,
			newStockLevel,
			reason: "order_paid",
			orderId: `order_${id}`,
			createdAt: new Date(clock).toISOString(),
		});
	};
	/** The old code's sale: read live 25, stage a draft of 24, log 24. */
	const oldSale = async (id: string) => {
		await shop.ctx.content?.update?.("products", shop.id, { stock_quantity: 24 });
		await row(id, -1, 24);
	};
	const publishTitle = async (title: string) => {
		await shop.ctx.content?.update?.("products", shop.id, { title });
		const published = await handleContentPublish(shop.db, "products", shop.id);
		if (!published.success) throw new Error("publish failed");
		await productAfterPublish({ content: { ...published.data.item }, collection: "products" }, shop.ctx);
	};

	it("counts the rows written against today's number, not older ones", async () => {
		await row("old", -1, 9); // written while the merchant's number was 10
		await oldSale("s1");
		await oldSale("s2");
		expect(await shop.stock()).toBe(23);
		await decrementForOrderItem(shop.ctx, shop.item("o_new"));
		expect(await shop.stock()).toBe(22);
	});

	it("an unrelated publish that creates the record still counts the draft-era sales", async () => {
		await row("s1", -1, 24);
		await row("s2", -1, 24);
		await publishTitle("Big enamel mug");
		expect((await shop.live()).data.stock_quantity).toBe(25);
		expect(await shop.stock()).toBe(23);
	});

	it("a publish that pushed a stale stock draft live still counts the draft-era sales", async () => {
		await oldSale("s1");
		await oldSale("s2");
		await oldSale("s3");
		await publishTitle("Big enamel mug");
		expect((await shop.live()).data.stock_quantity).toBe(24);
		expect(await shop.stock()).toBe(22);
	});

	it("doesn't count twice when the old writes did reach the live number", async () => {
		// Rows chain: each read the level the one before wrote, ending at 25.
		await row("l1", -2, 26);
		await row("l2", -1, 25);
		expect(await shop.stock()).toBe(25);
	});
});

describe("roll-up", () => {
	const target = async () => {
		const fields = normalizeProductFields((await shop.live()).data as Record<string, unknown>);
		return stockTarget(shop.id, fields);
	};
	const later = () => new Date(Date.now() + 2 * ROLLUP_SETTLE_MS);

	async function manySales(n: number) {
		await shop.stock(); // create the record
		await new Promise((r) => setTimeout(r, 100));
		// All rows after the record was created and before anything below.
		const base = Date.now() - 90;
		type Ledger = { put(id: string, data: Record<string, unknown>): Promise<void> };
		const store = (shop.ctx.storage as unknown as { inventory_ledger: Ledger }).inventory_ledger;
		for (let i = 0; i < n; i++) {
			await store.put(`r${i}`, {
				id: `r${i}`,
				productId: shop.id,
				delta: i % 5 === 0 ? 2 : -1,
				newStockLevel: 0,
				reason: "order_paid",
				createdAt: new Date(base + i).toISOString(),
			});
		}
	}

	it("folds old rows into the baseline and keeps the same count", async () => {
		await manySales(60); // 12 × +2, 48 × -1 → -24
		const t = await target();
		const first = await readStockDetail(shop.ctx, t, later());
		expect(first?.onHand).toBe(1);
		const rolled = await readStockDetail(shop.ctx, t, later());
		expect(rolled?.record.baseline).toBe(1);
		expect(rolled?.onHand).toBe(1);
		await decrementForOrderItem(shop.ctx, shop.item("o_after"));
		expect(await shop.stock()).toBe(0);
	});

	it("readers rolling up at once don't count twice", async () => {
		await manySales(60);
		const t = await target();
		const results = await Promise.all([1, 2, 3, 4].map(() => readStockDetail(shop.ctx, t, later())));
		expect(results.map((r) => r?.onHand)).toEqual([1, 1, 1, 1]);
		expect((await readStockDetail(shop.ctx, t, later()))?.onHand).toBe(1);
		expect(await shop.stock()).toBe(1);
	});

	it("rows newer than the settle time aren't rolled up", async () => {
		await manySales(60);
		const t = await target();
		await readStockDetail(shop.ctx, t); // now: every row is too recent
		expect((await readStockDetail(shop.ctx, t))?.record.baseline).toBe(25);
		expect(await shop.stock()).toBe(1);
	});
});
