/** The import's admin routes: what a preview says, and what applying it saves. */
import { describe, expect, it } from "bun:test";
import { strToU8 } from "fflate";
import type { ImportPreview, ImportResult, ImportRow } from "../src/import/types";
import { EDITOR, importShop } from "./helpers/import-shop";

type Shop = ReturnType<typeof importShop>;
const vendorRule = { vendorId: "v1", currency: "KES", markupPercent: 20, minMarkup: 10_000, feePercent: 2.5 };
const ownRule = { vendorId: "", currency: "KES", markupPercent: 0, minMarkup: 0, feePercent: 0 };
type Rule = typeof vendorRule;
const query = (rule: Rule) =>
	Object.fromEntries(Object.entries(rule).map(([key, value]) => [key, String(value)]));

async function preview(shop: Shop, csv: string, rule: Rule = vendorRule) {
	const { status, body } = await shop.call("admin/import/preview", {
		input: strToU8(csv),
		query: query(rule),
	});
	expect(body.error).toBeUndefined();
	expect(status).toBe(200);
	return body as unknown as ImportPreview;
}

async function onlyRow(shop: Shop, csv: string, rule?: Rule): Promise<ImportRow> {
	const { rows } = await preview(shop, csv, rule);
	expect(rows).toHaveLength(1);
	return rows[0] as ImportRow;
}

async function apply(shop: Shop, rows: ImportRow[], rule: Rule = vendorRule) {
	const { status, body } = await shop.call("admin/import/apply", { input: { settings: rule, rows } });
	expect(body.error).toBeUndefined();
	expect(status).toBe(200);
	return body.results as ImportResult[];
}

const kes = (amount: number) => ({ KES: { amount } });

describe("preview", () => {
	it("shows a new product with both prices, and saves nothing", async () => {
		const shop = importShop();
		const before = JSON.stringify([...shop.kvStore]);
		const { rows, ignoredColumns } = await preview(
			shop,
			"sku,name,vendor_list_price,notes\nCARD-1,Cards,\"2,000\",x\n",
		);
		expect(ignoredColumns).toEqual(["notes"]);
		expect(rows[0]).toMatchObject({
			line: 2,
			sku: "CARD-1",
			name: "Cards",
			action: "create",
			after: { shopPrice: 240_000, vendorPrice: 194_000 },
			problems: [],
		});
		expect(shop.writes).toEqual([]);
		expect(JSON.stringify([...shop.kvStore])).toBe(before);
	});

	it("finds a product by SKU whatever the case, and shows old and new prices", async () => {
		const shop = importShop();
		shop.add("a", { sku: "Card-1", vendor_id: "v1", prices: kes(200_000), vendor_prices: kes(150_000) });
		const row = await onlyRow(shop, "sku,vendor_list_price\ncard-1,2000\n");
		expect(row).toMatchObject({
			action: "update",
			productId: "a",
			name: "Product a",
			before: { shopPrice: 200_000, vendorPrice: 150_000 },
			after: { shopPrice: 240_000, vendorPrice: 194_000 },
			changes: ["shop_price", "vendor_list_price"],
		});
	});

	it("leaves blank cells alone, and calls a row that changes nothing unchanged", async () => {
		const shop = importShop();
		shop.add("a", { vendor_id: "v1", prices: kes(240_000), vendor_prices: kes(194_000), weight_grams: 90 });
		const sheet = "sku,name,vendor_list_price,weight_grams\na,,2000,\n";
		expect(await onlyRow(shop, sheet)).toMatchObject({ action: "unchanged", changes: [] });
	});

	it("compares with changes that wait to be published", async () => {
		const shop = importShop();
		shop.add("a", { vendor_id: "v1", prices: kes(100), vendor_prices: kes(100) });
		await shop.ctx.content?.update?.("products", "a", { prices: kes(240_000), vendor_prices: kes(194_000) });
		expect((await onlyRow(shop, "sku,vendor_list_price\na,2000\n")).action).toBe("unchanged");
	});

	it("reads every page of a large shop", async () => {
		const shop = importShop();
		for (let i = 0; i < 230; i++) shop.add(`old-${i}`, { prices: kes(100) });
		expect((await onlyRow(shop, "sku,name\nold-229,New name\n", ownRule)).action).toBe("update");
	});
});

describe("preview: messages for a row", () => {
	const cases: Array<{
		name: string;
		sheet: string;
		message: string;
		rule?: Rule;
		shop?: (shop: Shop) => void;
	}> = [
		{ name: "no SKU", sheet: "sku,name\n,Cards\n", message: "This row has no SKU." },
		{
			name: "a bad price",
			sheet: "sku,name,vendor_list_price\nA,Cards,1.2k\n",
			message: '"1.2k" is not a price. Use numbers only, such as 1200.',
		},
		{
			name: "a shop price below the pay",
			sheet: "sku,name,vendor_list_price,shop_price\nA,Cards,2000,1000\n",
			message: "The vendor would be paid more than the shop price.",
		},
		{
			name: "pay of nothing",
			sheet: "sku,name,vendor_list_price,shop_price\nA,Cards,10,4000\n",
			message: "The vendor would be paid nothing. Check the list price.",
		},
		{
			name: "another vendor's product",
			sheet: "sku,vendor_list_price\na,2000\n",
			shop: (shop) => shop.add("a", { vendor_id: "v2", prices: kes(100) }),
			message: "This product belongs to another vendor.",
		},
		{
			name: "a vendor's product, with no vendor chosen",
			sheet: "sku,shop_price\na,2000\n",
			rule: ownRule,
			shop: (shop) => shop.add("a", { vendor_id: "v2", prices: kes(100) }),
			message: "This product belongs to another vendor.",
		},
		{
			name: "a product with options",
			sheet: "sku,vendor_list_price\na,2000\n",
			shop: (shop) => {
				shop.add("a", { vendor_id: "v1", prices: kes(100) });
				shop.addVariant("x", { productId: "a", sku: "a-red" });
			},
			message: "This product has options. Change its prices by hand.",
		},
		{
			name: "a SKU an option uses",
			sheet: "sku,name,vendor_list_price\na-red,Red,2000\n",
			shop: (shop) => {
				shop.add("a", { prices: kes(100) });
				shop.addVariant("x", { productId: "a", sku: "A-RED" });
			},
			message: 'SKU "a-red" belongs to an option of another product.',
		},
		{
			name: "another currency with no vendor price",
			sheet: "sku,vendor_list_price\na,2000\n",
			shop: (shop) => shop.add("a", { vendor_id: "v1", prices: { ...kes(100), USD: { amount: 5 } } }),
			message: "This product also sells in USD with no vendor price. Remove that price first.",
		},
		{
			name: "an unknown category",
			sheet: "sku,name,vendor_list_price,category\nA,Cards,2000,Hats\n",
			message: 'No category called "Hats".',
		},
		{
			name: "a category name used twice",
			sheet: "sku,name,vendor_list_price,category\nA,Cards,2000,gift ideas\n",
			message: 'More than one category is called "gift ideas". Use its slug.',
		},
		{
			name: "a category on a published product, which would go live at once",
			sheet: "sku,category\na,Bags\n",
			rule: ownRule,
			shop: (shop) => shop.add("a", { prices: kes(100) }),
			message:
				"This product is published, so a new category would show at once. Leave category empty and change it by hand.",
		},
		{
			name: "an unknown picture",
			sheet: "sku,name,vendor_list_price,picture\nA,Cards,2000,hat.png\n",
			message: 'No picture called "hat.png" in the media library.',
		},
		{
			name: "a picture name used twice",
			sheet: "sku,name,vendor_list_price,picture\nA,Cards,2000,twin.webp\n",
			message: 'More than one picture is called "twin.webp" in the media library.',
		},
		{
			name: "a new picture on a product already in the shop",
			sheet: "sku,picture\na,cards.webp\n",
			rule: ownRule,
			shop: (shop) => shop.add("a", { prices: kes(100) }, "draft"),
			message: "This product is already in the shop. Leave picture empty and change it by hand.",
		},
		{
			name: "a new product with no name",
			sheet: "sku,vendor_list_price\nA,2000\n",
			message: "A new product needs a name.",
		},
		{
			name: "a long name",
			sheet: `sku,name,vendor_list_price\nA,${"x".repeat(201)},2000\n`,
			message: "The name is longer than 200 characters.",
		},
		{
			name: "a new product with no list price",
			sheet: "sku,name,shop_price\nA,Cards,2000\n",
			message: "Fill in vendor_list_price, so the vendor's pay can be worked out.",
		},
		{
			name: "a new product with no shop price, and no vendor chosen",
			sheet: "sku,name\nA,Cards\n",
			rule: ownRule,
			message: "A new product needs a shop_price.",
		},
		{
			name: "a list price with no vendor chosen",
			sheet: "sku,name,vendor_list_price,shop_price\nA,Cards,2000,3000\n",
			rule: ownRule,
			message: "Choose a vendor to use vendor_list_price, or leave it empty.",
		},
		{
			name: "part of a stock item",
			sheet: "sku,name,vendor_list_price,stock\nA,Cards,2000,1.5\n",
			message: '"1.5" is not a whole number. Check stock.',
		},
		{
			name: "a weight with a unit",
			sheet: "sku,name,vendor_list_price,weight_grams\nA,Cards,2000,250g\n",
			message: '"250g" is not a whole number. Check weight_grams.',
		},
		{
			name: "a SKU two products use",
			sheet: "sku,vendor_list_price\ndup,2000\n",
			shop: (shop) => {
				shop.add("a", { sku: "dup" });
				shop.add("b", { sku: "DUP" });
			},
			message: 'Two products in the shop use SKU "dup". Fix that first.',
		},
	];
	for (const { name, sheet, message, rule, shop: prepare } of cases) {
		it(name, async () => {
			const shop = importShop();
			prepare?.(shop);
			const row = await onlyRow(shop, sheet, rule);
			expect(row.problems).toEqual([message]);
			expect(row.action).toBe("error");
			// Sent on anyway, it is refused with the same words.
			expect(await apply(shop, [row], rule)).toMatchObject([{ ok: false, message }]);
			expect(shop.writes).toEqual([]);
		});
	}

	it("the same SKU on two rows", async () => {
		const shop = importShop();
		const { rows } = await preview(
			shop,
			"sku,name,vendor_list_price\nA,One,2000\nB,Two,2000\na,Three,2000\n",
		);
		expect(rows.map((row) => row.problems)).toEqual([
			['SKU "A" is also on row 4.'],
			[],
			['SKU "a" is also on row 2.'],
		]);
	});
});

describe("preview: refusals", () => {
	const send = (shop: Shop, input: Uint8Array, change: Record<string, string> = {}) =>
		shop.call("admin/import/preview", { input, query: { ...query(vendorRule), ...change } });
	const good = strToU8("sku\nA\n");

	it("passes on why the file was refused", async () => {
		const shop = importShop();
		expect(await send(shop, strToU8("%PDF-1.7"))).toEqual({
			status: 400,
			body: { error: "Use an Excel (.xlsx) or CSV file." },
		});
		expect((await send(shop, new Uint8Array(2 * 1024 * 1024 + 1))).status).toBe(413);
	});

	it("refuses settings that make no sense", async () => {
		const shop = importShop();
		for (const [change, message] of [
			[{ currency: "EUR" }, "Choose one of the shop's currencies."],
			[{ vendorId: "gone" }, "That vendor no longer exists. Choose another."],
			[{ markupPercent: "-1" }, "Markup must be from 0 to 1000%."],
			[{ markupPercent: "" }, "Markup must be from 0 to 1000%."],
			[{ minMarkup: "1.5" }, "Smallest markup must be 0 or more."],
			[{ feePercent: "21" }, "Payment fee must be from 0 to 20%."],
		] as Array<[Record<string, string>, string]>) {
			expect(await send(shop, good, change)).toEqual({ status: 400, body: { error: message } });
		}
	});

	it("is for admins only, on every route", async () => {
		const shop = importShop();
		for (const user of [EDITOR, undefined]) {
			for (const [route, input] of [
				["admin/import/preview", good],
				["admin/import/apply", { settings: vendorRule, rows: [] }],
				["admin/import/settings", undefined],
			] as const) {
				const { status, body } = await shop.call(route, { input, user, query: query(vendorRule) });
				expect(status).toBe(403);
				expect(body.error).toMatchObject({ message: "Only admins can import products." });
			}
		}
	});

	it("says so on an EmDash too old to give the plugin what it needs", async () => {
		const shop = importShop();
		Object.assign(shop.ctx, { taxonomies: undefined });
		const { status, body } = await send(shop, good);
		expect(status).toBe(501);
		expect(body.error).toBe("Importing products needs EmDash 1.1 or later.");
	});
});

describe("apply", () => {
	it("saves a new product as a draft, with everything the sheet has", async () => {
		const shop = importShop();
		const row = await onlyRow(
			shop,
			'sku,name,vendor_list_price,description,category,stock,weight_grams,picture\nCARD-1,Cards,2000,"One\nline.\n\nTwo.",Business cards,40,250,Cards.webp\n',
		);
		const [result] = await apply(shop, [row]);
		expect(result).toMatchObject({ line: 2, sku: "CARD-1", ok: true, message: "Saved as a new draft." });
		const [product] = shop.bySku("CARD-1");
		expect(product?.status).toBe("draft");
		expect(result?.productId).toBe(product?.id as string);
		expect(product?.data).toMatchObject({
			title: "Cards",
			type: "simple",
			vendor_id: "v1",
			prices: kes(240_000),
			vendor_prices: kes(194_000),
			manage_stock: true,
			stock_quantity: 40,
			stock_status: "instock",
			weight_grams: 250,
			featured_image: {
				provider: "local",
				id: "m_card",
				alt: "Cards",
				width: 800,
				height: 600,
				mimeType: "image/webp",
				filename: "cards.webp",
			},
		});
		const blocks = product?.data.description as Array<{ children: Array<{ text: string }> }>;
		expect(blocks.map((block) => block.children[0]?.text)).toEqual(["One\nline.", "Two."]);
		expect([...(shop.entryTerms.get(product?.id as string) ?? [])]).toEqual(["t_cards"]);
	});

	it("does not track stock when the sheet has none", async () => {
		const shop = importShop();
		const row = await onlyRow(shop, "sku,name,shop_price\nA,Cards,50\n", ownRule);
		await apply(shop, [row], ownRule);
		const data = shop.bySku("A")[0]?.data;
		expect(data).toMatchObject({ manage_stock: false, prices: kes(5000) });
		expect(data).not.toHaveProperty("vendor_id");
		expect(data).not.toHaveProperty("vendor_prices");
	});

	it("keeps a published product's live price until someone publishes", async () => {
		const shop = importShop();
		const prices = { KES: { amount: 100_000, compareAtAmount: 900_000 }, USD: { amount: 900 } };
		shop.add("a", { vendor_id: "v1", prices, vendor_prices: { ...kes(90_000), USD: { amount: 800 } } });
		const row = await onlyRow(shop, "sku,vendor_list_price\na,2000\n");
		expect(await apply(shop, [row])).toMatchObject([
			{ ok: true, message: "Saved. The change shows when you publish it.", productId: "a" },
		]);
		expect(shop.products.get("a")?.data.prices).toEqual(prices);
		expect(shop.pending("a").prices).toEqual({
			KES: { amount: 240_000, compareAtAmount: 900_000 },
			USD: { amount: 900 },
		});
		expect(shop.pending("a").vendor_prices).toEqual({ ...kes(194_000), USD: { amount: 800 } });
	});

	it("saves good rows beside bad ones", async () => {
		const shop = importShop();
		const { rows } = await preview(
			shop,
			"sku,name,vendor_list_price\nA,One,2000\nB,Two,oops\nC,Three,3000\n",
		);
		expect((await apply(shop, rows)).map((result) => result.ok)).toEqual([true, false, true]);
		expect(shop.writes).toEqual(["create A", "create C"]);
	});

	it("does not save a price that is not the one it works out itself", async () => {
		const shop = importShop();
		const row = await onlyRow(shop, "sku,name,vendor_list_price\nA,Cards,2000\n");
		const forged = { ...row, after: { shopPrice: 100, vendorPrice: 50 } };
		const raised = { ...vendorRule, markupPercent: 50 };
		for (const [rows, rule] of [[[forged], vendorRule], [[row], raised]] as const) {
			expect(await apply(shop, [...rows], rule)).toMatchObject([
				{ ok: false, message: "The price is not the one in the preview. Preview again." },
			]);
		}
		expect(shop.writes).toEqual([]);
	});

	it("does not overwrite an edit made after the preview", async () => {
		const shop = importShop();
		shop.add("a", { vendor_id: "v1", prices: kes(100), vendor_prices: kes(100) });
		const row = await onlyRow(shop, "sku,vendor_list_price\na,2000\n");
		await shop.ctx.content?.update?.("products", "a", { title: "Edited by hand" });
		expect(await apply(shop, [row])).toMatchObject([
			{ ok: false, message: "Someone changed this product after the preview. Preview again." },
		]);
		expect(shop.pending("a").prices).toEqual(kes(100));
	});

	it("does not overwrite a product made after the preview with the same SKU", async () => {
		const shop = importShop();
		const row = await onlyRow(shop, "sku,name,vendor_list_price\na,Cards,2000\n");
		shop.add("a", { prices: kes(100) });
		expect((await apply(shop, [row]))[0]?.message).toBe(
			"Someone changed this product after the preview. Preview again.",
		);
	});

	it("can send the same rows twice, or the same sheet, without doubling anything", async () => {
		const shop = importShop();
		shop.add("old", { vendor_id: "v1", prices: kes(100), vendor_prices: kes(100) });
		const sheet =
			'sku,name,vendor_list_price,description,category,stock,picture\nA,One,2000,"x\n\ny",bags,3,cards.webp\nold,,2000,,,,\n';
		const { rows } = await preview(shop, sheet);
		await apply(shop, rows);
		const saved = shop.writes.length;
		// The answer was lost on the way, so the browser sends the same rows again.
		expect(await apply(shop, rows)).toMatchObject([
			{ ok: true, message: "Already saved." },
			{ ok: true, message: "Already saved." },
		]);
		expect((await preview(shop, sheet)).rows.map((row) => row.action)).toEqual([
			"unchanged",
			"unchanged",
		]);
		expect(shop.writes).toHaveLength(saved);
	});

	it("says when only the category failed, and finishes it the next time", async () => {
		const shop = importShop();
		const sheet = "sku,name,vendor_list_price,category\nA,One,2000,Bags\n";
		shop.failures.addTerms = "D1_ERROR";
		expect(await apply(shop, [await onlyRow(shop, sheet)])).toMatchObject([
			{ ok: false, message: "Saved as a draft, but not put in its category. Preview the sheet again." },
		]);
		shop.failures.addTerms = "";
		const again = await onlyRow(shop, sheet);
		expect(again).toMatchObject({ action: "update", changes: ["category"] });
		expect((await apply(shop, [again]))[0]?.ok).toBe(true);
		expect(shop.bySku("A")).toHaveLength(1);
		expect([...shop.entryTerms.values()].map((ids) => [...ids])).toEqual([["t_bags"]]);
	});

	it("carries on when the shop cannot save a row, and does not show the raw error", async () => {
		const shop = importShop();
		const { rows } = await preview(shop, "sku,name,vendor_list_price\nA,One,2000\n");
		shop.failures.create = "D1_ERROR: disk";
		expect((await apply(shop, rows))[0]).toMatchObject({
			ok: false,
			message: "The shop could not save this product. Preview the sheet again.",
		});
		shop.failures.create = "UNIQUE constraint failed: ec_products.sku";
		expect((await apply(shop, rows))[0]?.message).toBe(
			'SKU "A" is already taken. Look for it in the trash.',
		);
	});

	it("saves one batch at a time", async () => {
		const shop = importShop();
		const { rows } = await preview(shop, "sku,name,vendor_list_price\nA,One,2000\n");
		const body = { settings: vendorRule, rows };
		const answers = await Promise.all([
			shop.call("admin/import/apply", { input: body }),
			shop.call("admin/import/apply", { input: body }),
		]);
		expect(answers.map((answer) => answer.status).sort()).toEqual([200, 409]);
		expect(answers.find((answer) => answer.status === 409)?.body.error).toBe(
			"Another import is being saved. Wait a minute, then try again.",
		);
		expect(shop.bySku("A")).toHaveLength(1);
		// The first one let go of its place.
		expect((await apply(shop, rows))[0]?.message).toBe("Already saved.");
	});

	it("takes up to 10 well-formed rows", async () => {
		const shop = importShop();
		const row = await onlyRow(shop, "sku,name,vendor_list_price\nA,One,2000\n");
		for (const rows of [Array(11).fill(row), "A", [{ line: 2 }], [{ source: { line: 2, cells: { sku: 5 } } }]]) {
			const { status } = await shop.call("admin/import/apply", { input: { settings: vendorRule, rows } });
			expect(status).toBe(400);
		}
		expect(shop.writes).toEqual([]);
	});
});

describe("settings", () => {
	it("start at zero, then remember what each vendor's last import used", async () => {
		const shop = importShop();
		const last = async (vendorId: string) =>
			(await shop.call("admin/import/settings", { query: { vendorId } })).body;
		const fresh = { currency: "KES", markupPercent: 0, minMarkup: 0, feePercent: 0 };
		expect(await last("v1")).toEqual({ vendorId: "v1", ...fresh });
		const row = await onlyRow(shop, "sku,name,vendor_list_price\nA,One,2000\n");
		expect(await last("v1")).toEqual({ vendorId: "v1", ...fresh });
		await apply(shop, [row]);
		expect(await last("v1")).toEqual(vendorRule);
		expect(await last("v2")).toEqual({ vendorId: "v2", ...fresh });
		expect(await last("")).toEqual({ vendorId: null, ...fresh });
	});
});
