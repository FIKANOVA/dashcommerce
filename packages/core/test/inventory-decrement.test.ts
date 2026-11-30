import { describe, expect, it } from "bun:test";
import type { PluginContext } from "emdash";
import { decrementForOrderItem, OversoldError } from "../src/inventory/decrement";
import { restoreForOrderItem } from "../src/inventory/restore";
import {
	readStock,
	resetFromLiveProduct,
	setStock,
	stockTarget,
} from "../src/inventory/stock";
import { money } from "../src/money";
import { normalizeProductFields } from "../src/products/normalize";
import type { InventoryLedgerEntry, OrderItem, ProductFields } from "../src/types";

/**
 * Our camelCase ProductFields fixture as the snake_case `data` EmDash
 * returns from content.get.
 */
function toSnake(f: ProductFields): Record<string, unknown> {
	return {
		title: f.title,
		type: f.type,
		prices: f.prices,
		sku: f.sku,
		manage_stock: f.manageStock,
		stock_quantity: f.stockQuantity,
		stock_status: f.stockStatus,
		backorders: f.backorders,
		low_stock_threshold: f.lowStockThreshold,
		below_threshold_at: f.belowThresholdAt,
		weight_grams: f.weightGrams,
		tax_class: f.taxClass,
		shipping_class_slug: f.shippingClassSlug,
		featured: f.featured,
		is_downloadable: f.isDownloadable,
		is_virtual: f.isVirtual,
	};
}

type Row = Record<string, unknown>;

/**
 * A PluginContext stand-in. `ctx.content.update` behaves like EmDash 1.6's
 * `updateDraftAware` on a collection with revisions: the write is staged as
 * a draft and the live row (what `get` returns) stays as it was. Storage
 * collections are in memory, with equality `where` like EmDash's.
 */
function makeCtx(opts: { product?: ProductFields; variantStock?: number | null }) {
	const live = new Map<string, { id: string; status: string; data: Row }>();
	if (opts.product) live.set("p1", { id: "p1", status: "published", data: toSnake(opts.product) });
	const drafts = new Map<string, Row>();
	const collections = new Map<string, Map<string, Row>>();
	const col = (name: string) => {
		let c = collections.get(name);
		if (!c) collections.set(name, (c = new Map()));
		return c;
	};
	if (opts.variantStock !== undefined) {
		col("product_variants").set("v1", {
			id: "v1",
			productId: "p1",
			sku: "SKU-V1",
			prices: {},
			stockQuantity: opts.variantStock,
			weightGrams: null,
			attributes: {},
			isActive: true,
			createdAt: "2026-01-01T00:00:00Z",
			updatedAt: "2026-01-01T00:00:00Z",
		});
	}
	const tick = () => new Promise((r) => setTimeout(r, 0));
	const storage = new Proxy(
		{},
		{
			get(_t, name: string) {
				const c = col(name);
				return {
					async get(id: string) {
						await tick();
						return c.get(id) ?? null;
					},
					async put(id: string, data: Row) {
						await tick();
						c.set(id, data);
					},
					async query(q: { where?: Row } = {}) {
						await tick();
						const items = [...c.entries()]
							.map(([id, data]) => ({ id, data }))
							.filter((r) => Object.entries(q.where ?? {}).every(([k, v]) => (r.data[k] ?? null) === v));
						return { items, hasMore: false };
					},
				};
			},
		},
	);
	const ctx = {
		content: {
			async get(collection: string, id: string) {
				await tick();
				return collection === "products" ? (live.get(id) ?? null) : null;
			},
			async update(collection: string, id: string, patch: Row) {
				const row = collection === "products" ? live.get(id) : undefined;
				if (row) drafts.set(id, { ...(drafts.get(id) ?? row.data), ...patch });
				return row ?? null;
			},
		},
		storage,
		log: { debug() {}, info() {}, warn() {}, error() {} },
	} as unknown as PluginContext;
	const ledger = () => [...col("inventory_ledger").values()] as unknown as InventoryLedgerEntry[];
	/** Merchant publishes a new live row. */
	const publish = (patch: Row) => {
		const row = live.get("p1");
		if (row) row.data = { ...row.data, ...patch };
	};
	const stock = async (variantId?: string) => {
		const row = live.get("p1");
		const fields = normalizeProductFields((row?.data ?? {}) as Row);
		const variant = variantId ? (col("product_variants").get(variantId) as never) : null;
		return readStock(ctx, stockTarget("p1", row ? fields : null, variant));
	};
	return { ctx, live, drafts, col, ledger, publish, stock };
}

function orderItem(overrides: Partial<OrderItem> = {}): OrderItem {
	return {
		id: "oi1",
		orderId: "o1",
		productId: "p1",
		sku: "SKU",
		name: "Widget",
		quantity: 1,
		unitPrice: money("USD", 1000),
		lineSubtotal: money("USD", 1000),
		discountAmount: money("USD", 0),
		taxAmount: money("USD", 0),
		total: money("USD", 1000),
		isDigital: false,
		...overrides,
	};
}

function baseProduct(overrides: Partial<ProductFields> = {}): ProductFields {
	return {
		title: "Widget",
		type: "simple",
		prices: { USD: { amount: 1000 } },
		sku: "SKU",
		manageStock: true,
		stockQuantity: 5,
		stockStatus: "instock",
		backorders: "no",
		lowStockThreshold: null,
		belowThresholdAt: null,
		weightGrams: null,
		taxClass: "standard",
		shippingClassSlug: null,
		featured: false,
		isDownloadable: false,
		isVirtual: false,
		...overrides,
	};
}

describe("decrementForOrderItem: product", () => {
	it("lowers live stock, and the next read sees it", async () => {
		const h = makeCtx({ product: baseProduct({ stockQuantity: 5 }) });
		const result = await decrementForOrderItem(h.ctx, orderItem({ quantity: 2 }));
		expect(result.newStock).toBe(3);
		expect(await h.stock()).toBe(3);
		await decrementForOrderItem(h.ctx, orderItem({ orderId: "o2", quantity: 1 }));
		expect(await h.stock()).toBe(2);
	});

	it("writes nothing to the product, so no draft is staged", async () => {
		const h = makeCtx({ product: baseProduct({ stockQuantity: 5, lowStockThreshold: 4 }) });
		await decrementForOrderItem(h.ctx, orderItem({ quantity: 2 }));
		expect(h.drafts.size).toBe(0);
		expect(h.live.get("p1")?.data.stock_quantity).toBe(5);
	});

	it("appends one ledger row per movement", async () => {
		const h = makeCtx({ product: baseProduct({ stockQuantity: 5 }) });
		await decrementForOrderItem(h.ctx, orderItem({ quantity: 2 }));
		expect(h.ledger()).toEqual([
			expect.objectContaining({ productId: "p1", delta: -2, newStockLevel: 3, reason: "order_paid", orderId: "o1" }),
		]);
	});

	it("two orders paid together both count", async () => {
		const h = makeCtx({ product: baseProduct({ stockQuantity: 5 }) });
		await Promise.all([
			decrementForOrderItem(h.ctx, orderItem({ orderId: "o1", quantity: 1 })),
			decrementForOrderItem(h.ctx, orderItem({ orderId: "o2", quantity: 1 })),
		]);
		expect(await h.stock()).toBe(3);
	});

	it("throws OversoldError, writing nothing, when stock would go negative", async () => {
		const h = makeCtx({ product: baseProduct({ stockQuantity: 1 }) });
		await expect(decrementForOrderItem(h.ctx, orderItem({ quantity: 3 }))).rejects.toBeInstanceOf(
			OversoldError,
		);
		expect(h.ledger()).toHaveLength(0);
		expect(await h.stock()).toBe(1);
	});

	it("skips products that don't track stock", async () => {
		const h = makeCtx({ product: baseProduct({ manageStock: false, stockQuantity: null }) });
		const result = await decrementForOrderItem(h.ctx, orderItem());
		expect(result.newStock).toBeNull();
		expect(h.ledger()).toHaveLength(0);
	});

	it("reports crossing the low-stock threshold once", async () => {
		const h = makeCtx({ product: baseProduct({ stockQuantity: 10, lowStockThreshold: 5 }) });
		expect((await decrementForOrderItem(h.ctx, orderItem({ quantity: 6 }))).belowThreshold).toBe(true);
		expect((await decrementForOrderItem(h.ctx, orderItem({ orderId: "o2" }))).belowThreshold).toBe(false);
	});
});

describe("decrementForOrderItem: variant", () => {
	it("lowers the variant's live stock and leaves its stockQuantity as the merchant set it", async () => {
		const h = makeCtx({ product: baseProduct(), variantStock: 4 });
		const result = await decrementForOrderItem(h.ctx, orderItem({ variantId: "v1", quantity: 2 }));
		expect(result.newStock).toBe(2);
		expect(await h.stock("v1")).toBe(2);
		expect((h.col("product_variants").get("v1") as { stockQuantity: number }).stockQuantity).toBe(4);
		// The product's own stock is separate.
		expect(await h.stock()).toBe(5);
	});

	it("throws OversoldError for a variant going negative", async () => {
		const h = makeCtx({ product: baseProduct(), variantStock: 1 });
		await expect(
			decrementForOrderItem(h.ctx, orderItem({ variantId: "v1", quantity: 2 })),
		).rejects.toBeInstanceOf(OversoldError);
	});

	it("skips a variant that doesn't track stock", async () => {
		const h = makeCtx({ product: baseProduct(), variantStock: null });
		expect((await decrementForOrderItem(h.ctx, orderItem({ variantId: "v1" }))).newStock).toBeNull();
	});

	it("a new stockQuantity saved on the variant resets its live stock", async () => {
		const h = makeCtx({ product: baseProduct(), variantStock: 4 });
		await decrementForOrderItem(h.ctx, orderItem({ variantId: "v1", quantity: 3 }));
		const v = h.col("product_variants").get("v1") as Row;
		h.col("product_variants").set("v1", { ...v, stockQuantity: 10 });
		expect(await h.stock("v1")).toBe(10);
	});
});

describe("restoreForOrderItem", () => {
	it("puts refunded units back on live stock, with a ledger row", async () => {
		const h = makeCtx({ product: baseProduct({ stockQuantity: 5 }) });
		await decrementForOrderItem(h.ctx, orderItem({ quantity: 2 }));
		const result = await restoreForOrderItem(h.ctx, {
			orderItem: orderItem({ quantity: 2 }),
			quantity: 2,
			reason: "refund",
			refundId: "r1",
		});
		expect(result.newStock).toBe(5);
		expect(await h.stock()).toBe(5);
		expect(h.ledger().map((e) => e.reason)).toEqual(["order_paid", "refund"]);
		expect(h.drafts.size).toBe(0);
	});
});

describe("merchant stock edits", () => {
	it("publishing a new stock_quantity resets live stock; older sales stop counting", async () => {
		const h = makeCtx({ product: baseProduct({ stockQuantity: 5 }) });
		await decrementForOrderItem(h.ctx, orderItem({ quantity: 2 }));
		await new Promise((r) => setTimeout(r, 2));
		h.publish({ stock_quantity: 20 });
		const fields = normalizeProductFields(h.live.get("p1")?.data as Row);
		expect(await resetFromLiveProduct(h.ctx, "p1", fields)).toBe("reset");
		expect(await h.stock()).toBe(20);
		await decrementForOrderItem(h.ctx, orderItem({ orderId: "o2", quantity: 1 }));
		expect(await h.stock()).toBe(19);
	});

	it("a draft save doesn't change live stock", async () => {
		const h = makeCtx({ product: baseProduct({ stockQuantity: 5 }) });
		await decrementForOrderItem(h.ctx, orderItem({ quantity: 2 }));
		await h.ctx.content?.update?.("products", "p1", { stock_quantity: 50 });
		const fields = normalizeProductFields(h.live.get("p1")?.data as Row);
		expect(await resetFromLiveProduct(h.ctx, "p1", fields)).toBe("unchanged");
		expect(await h.stock()).toBe(3);
	});

	it("an admin Set records the difference, so a sale at the same time still counts", async () => {
		const h = makeCtx({ product: baseProduct({ stockQuantity: 5 }) });
		const target = stockTarget("p1", normalizeProductFields(h.live.get("p1")?.data as Row));
		expect(await setStock(h.ctx, target, 8)).toBe(8);
		await decrementForOrderItem(h.ctx, orderItem({ quantity: 1 }));
		expect(await h.stock()).toBe(7);
		expect(h.ledger().find((e) => e.reason === "admin_adjustment")?.delta).toBe(3);
	});
});
