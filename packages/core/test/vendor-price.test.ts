/**
 * A vendor price is the exact amount a vendor is paid for one unit. The shop
 * keeps whatever is left of what the shopper pays for the item, so a coupon
 * comes out of the shop's part and never the vendor's.
 *
 * Amounts are KES minor units: KES 490 is 49_000.
 */
import { afterEach, describe, expect, it } from "bun:test";
import type { PluginContext, RouteContext } from "emdash";
import { productBeforeSave } from "../src/hooks/content";
import { format } from "../src/money";
import { refundOrder } from "../src/orders/refund";
import {
	type InitCheckoutInput,
	type CreateRefundInput,
	createMockPaymentProvider,
	registerPaymentProvider,
	resetPaymentProviders,
} from "../src/payment-provider";
import { parseVariantWrite } from "../src/products/variants";
import { cartRoutes } from "../src/routes/cart";
import { checkoutRoutes } from "../src/routes/checkout";
import { productsPublicRoutes } from "../src/routes/products-public";
import { validateSettingsKey } from "../src/settings/schema";
import type { CartState, Order, Vendor } from "../src/types";
import { deliverWebhook, makeRouteContext } from "./helpers/route-harness";

afterEach(() => resetPaymentProviders());

const kes = (amount: number) => ({ currency: "KES", amount });
const address = {
	firstName: "Ada",
	lastName: "Shopper",
	line1: "1 Road",
	city: "Town",
	region: "",
	postalCode: "",
	country: "KE",
};

function vendor(id: string, shipping: number): Vendor {
	return {
		id,
		name: `Vendor ${id}`,
		email: `${id}@example.com`,
		onboardingStatus: "active",
		platformFeePercent: 0,
		detailsSubmitted: true,
		chargesEnabled: true,
		payoutsEnabled: true,
		paymentAccounts: {
			mock: { accountReference: `RS_${id}`, status: "active", updatedAt: "2026-01-01T00:00:00Z" },
		},
		shippingRules: [{ countries: ["KE"], fee: { KES: shipping } }],
		createdAt: "2026-01-01T00:00:00Z",
		updatedAt: "2026-01-01T00:00:00Z",
	};
}

interface Product {
	price: number;
	vendorId?: string;
	vendorPrice?: number;
	type?: string;
}

type Routes = Record<string, { handler: (routeCtx: RouteContext, ctx: never) => unknown }>;

/** A shop taking split payments through the mock provider, with a 10% platform fee. */
function store(
	products: Record<string, Product>,
	options: { shipping?: number; feePercent?: number } = {},
) {
	const seen: InitCheckoutInput[] = [];
	const refunds: CreateRefundInput[] = [];
	const mock = createMockPaymentProvider();
	registerPaymentProvider({
		...mock,
		capabilities: { ...mock.capabilities, splits: true, coupons: true },
		async initCheckout(ctx, input, creds) {
			seen.push(input);
			return mock.initCheckout(ctx, input, creds);
		},
		async refund(ctx, input, creds) {
			refunds.push(input);
			return mock.refund(ctx, input, creds);
		},
	});
	const harness = makeRouteContext({
		"settings:paymentProvider": "mock",
		"settings:mockSecretKey": "mock-secret-key",
		"settings:mockWebhookSecret": "test-secret",
		"settings:defaultCurrency": "KES",
		"settings:connectPlatformFeePercent": 10,
		...(options.feePercent !== undefined
			? { "settings:paymentFeePercent": options.feePercent }
			: {}),
	});
	const { ctx, getCol } = harness;
	(ctx.content as unknown as { get: unknown }).get = async (_collection: string, id: string) => {
		const p = products[id];
		if (!p) return null;
		return {
			id,
			status: "published",
			data: {
				title: id,
				type: p.type ?? "simple",
				prices: { KES: { amount: p.price } },
				manage_stock: false,
				...(p.vendorId ? { vendor_id: p.vendorId } : {}),
				// EmDash hands a JSON field back as text or parsed; use text here.
				...(p.vendorPrice !== undefined
					? { vendor_prices: JSON.stringify({ KES: { amount: p.vendorPrice } }) }
					: {}),
			},
		};
	};
	for (const id of ["v1", "v2"])
		getCol("vendors").set(id, vendor(id, options.shipping ?? 0) as never);
	getCol("shipping_zones").set("ke", { name: "Kenya", order: 0, locations: [{ country: "KE" }] });
	getCol("shipping_methods").set("courier", {
		title: "Courier",
		enabled: true,
		zoneId: "ke",
		config: { type: "flat_rate", amount: kes(500) },
	});

	const call = async (routes: Routes, path: string, input: Record<string, unknown> = {}) => {
		const res = (await routes[path]!.handler(
			{
				...ctx,
				input,
				request: new Request(`https://shop.example/${path}`, {
					method: "POST",
					headers: { Cookie: "dashcommerce_sid=s1" },
				}),
			} as RouteContext,
			ctx as never,
		)) as Response;
		// biome-ignore lint/suspicious/noExplicitAny: route bodies are read loosely in assertions
		return { status: res.status, body: (await res.json()) as any };
	};
	const cart = (path: string, input?: Record<string, unknown>) =>
		call(cartRoutes as Routes, path, input);
	return {
		...harness,
		seen,
		refunds,
		cart,
		/** Put `[product, quantity, variant]` lines in the cart and ship them to Kenya. */
		async fill(...lines: Array<[string, number?, string?]>) {
			for (const [productId, quantity = 1, variantId] of lines) {
				const added = await cart("cart/items", {
					productId,
					quantity,
					...(variantId ? { variantId } : {}),
				});
				expect(added.status).toBe(200);
			}
			await cart("cart/contact", {
				email: "shopper@example.com",
				billingAddress: address,
				shippingAddress: address,
			});
		},
		variant(id: string, productId: string, price?: number, vendorPrice?: number) {
			getCol("product_variants").set(id, {
				id,
				productId,
				sku: id,
				prices: price === undefined ? {} : { KES: { amount: price } },
				...(vendorPrice === undefined ? {} : { vendorPrices: { KES: { amount: vendorPrice } } }),
				stockQuantity: null,
				weightGrams: null,
				attributes: { size: id },
				isActive: true,
			});
		},
		coupon(
			discountType: "fixed_cart" | "percent_cart" | "free_shipping",
			discountValue: number,
			vendorId = "v1",
		) {
			const code = `OFF-${vendorId}`.toUpperCase();
			getCol("coupons").set(code, {
				code,
				discountType,
				discountValue,
				currency: "KES",
				status: "active",
				excludeSaleItems: false,
				usageCount: 0,
				individualUse: false,
				vendorId,
			});
			return cart("cart/coupon", { code });
		},
		checkout: () => call(checkoutRoutes as Routes, "checkout/create-session"),
		async pay(orderDraftId: string, amount: number): Promise<Order> {
			const res = await deliverWebhook(
				ctx,
				JSON.stringify({
					id: `evt_${orderDraftId}`,
					type: "charge.succeeded",
					orderDraftId,
					paymentReference: `pay_${orderDraftId}`,
					checkoutReference: `mock_ref_${orderDraftId}`,
					amount,
					currency: "KES",
				}),
				{ "x-mock-signature": "signed" },
			);
			expect(res.status).toBe(200);
			const [id, data] = [...getCol("orders").entries()][0]!;
			return { ...data, id } as unknown as Order;
		},
	};
}

const paid = (s: ReturnType<typeof store>) =>
	(s.seen.at(-1)?.allocations ?? []).map((a) => [a.vendorId, a.amountMinor]);

describe("a vendor price pays the vendor exactly that", () => {
	// 10% on top of the vendor's price, and at least KES 50.
	it.each([
		{ vendorPrice: 10_000, price: 15_000, cut: 5_000 },
		{ vendorPrice: 49_000, price: 54_000, cut: 5_000 },
		{ vendorPrice: 50_000, price: 55_000, cut: 5_000 },
		{ vendorPrice: 120_000, price: 132_000, cut: 12_000 },
	])("$vendorPrice sold at $price leaves the shop $cut", async ({ vendorPrice, price, cut }) => {
		const s = store({ mug: { price, vendorId: "v1", vendorPrice } });
		await s.fill(["mug"]);

		expect((await s.checkout()).status).toBe(200);

		expect(paid(s)).toEqual([["v1", vendorPrice]]);
		expect(s.seen[0]?.platformRemainderMinor).toBe(cut);
	});

	it("counts every unit, and adds the vendor's delivery on top", async () => {
		const s = store(
			{ mug: { price: 54_000, vendorId: "v1", vendorPrice: 49_000 } },
			{ shipping: 30_000 },
		);
		await s.fill(["mug", 3]);

		await s.checkout();

		expect(paid(s)).toEqual([["v1", 3 * 49_000 + 30_000]]);
		expect(s.seen[0]?.platformRemainderMinor).toBe(15_000);
	});

	it("uses the variant's own vendor price, then the product's", async () => {
		const s = store({
			tee: { price: 132_000, vendorId: "v1", vendorPrice: 120_000, type: "variable" },
		});
		s.variant("m", "tee");
		s.variant("xl", "tee", 154_000, 140_000);
		await s.fill(["tee", 1, "m"], ["tee", 1, "xl"]);

		await s.checkout();

		expect(paid(s)).toEqual([["v1", 260_000]]);
		expect(s.seen[0]?.platformRemainderMinor).toBe(26_000);
	});

	it("tells the vendor which variant was bought, and that they are paid its price plus delivery", async () => {
		const s = store(
			{ tee: { price: 200_000, vendorId: "v1", vendorPrice: 170_000, type: "variable" } },
			{ shipping: 25_000 },
		);
		const mail: Array<{ to: string; text: string; html: string }> = [];
		Object.assign(s.ctx, {
			email: { send: async (message: (typeof mail)[number]) => void mail.push(message) },
		});
		s.variant("m", "tee");
		await s.fill(["tee", 2, "m"]);

		const session = await s.checkout();
		const order = await s.pay(session.body.orderDraftId, 425_000);

		// Not the 10% fee, which would leave the vendor 385,000.
		expect(paid(s)).toEqual([["v1", 2 * 170_000 + 25_000]]);
		expect(order.sellerSplits?.[0]?.vendorAmount).toEqual(kes(365_000));
		const message = mail.find((m) => m.to === "v1@example.com");
		expect(message?.text).toContain("2 × tee (size: m) — ");
		expect(message?.html).toContain("tee (size: m)");
		expect(message?.text).toContain(`Shipping: ${format(kes(25_000))}`);
		expect(message?.text).toContain(`Shop's part: -${format(kes(60_000))}`);
		expect(message?.text).toContain(`Paid to you: ${format(kes(365_000))}`);
		expect(message?.text).not.toContain("Platform fee");
	});

	it("keeps the percentage for a product without one", async () => {
		const s = store({ mug: { price: 54_000, vendorId: "v1" } });
		await s.fill(["mug"]);

		await s.checkout();

		expect(paid(s)).toEqual([["v1", 48_600]]);
	});

	it("is ignored on a product no vendor sells", async () => {
		const s = store({ own: { price: 54_000, vendorPrice: 49_000 } });
		await s.fill(["own"]);
		await s.cart("cart/shipping-method", { methodId: "courier" });

		expect((await s.checkout()).status).toBe(200);

		expect(s.seen[0]?.allocations).toBeUndefined();
	});

	it("refuses a sale below the vendor price, even beside a line that makes up for it", async () => {
		const s = store({
			loss: { price: 40_000, vendorId: "v1", vendorPrice: 49_000 },
			gain: { price: 90_000, vendorId: "v1", vendorPrice: 10_000 },
		});
		await s.fill(["loss"], ["gain"]);

		const { status, body } = await s.checkout();

		expect(status).toBe(409);
		expect(body.error).toContain("loss is priced below what its vendor is paid");
		expect(s.seen).toEqual([]);
	});
});

describe("mixed carts", () => {
	it("splits exact, percentage and the shop's own lines, and records it on the order", async () => {
		const s = store(
			{
				mug: { price: 54_000, vendorId: "v1", vendorPrice: 49_000 },
				pen: { price: 10_000, vendorId: "v1" },
				bag: { price: 132_000, vendorId: "v2", vendorPrice: 120_000 },
				own: { price: 20_000 },
			},
			{ shipping: 30_000 },
		);
		await s.fill(["mug", 2], ["pen"], ["bag"], ["own"]);
		await s.cart("cart/shipping-method", { methodId: "courier" });

		const session = await s.checkout();

		expect(session.status).toBe(200);
		// v1: 2 × 490 exactly, 90% of 100, and 300 delivery.
		expect(paid(s)).toEqual([
			["v1", 98_000 + 9_000 + 30_000],
			["v2", 120_000 + 30_000],
		]);
		const total = 108_000 + 10_000 + 132_000 + 20_000 + 60_500;
		expect(s.seen[0]?.amount).toBe(total);
		expect(s.seen[0]?.platformRemainderMinor).toBe(10_000 + 1_000 + 12_000 + 20_500);

		const order = await s.pay(session.body.orderDraftId, total);
		expect(
			order.sellerSplits?.map((row) => [
				row.vendorId,
				row.vendorPriceTotal?.amount,
				row.platformFeePercent,
				row.platformFee.amount,
				row.vendorAmount.amount,
			]),
		).toEqual([
			["v1", 98_000, 10, 11_000, 137_000],
			["v2", 120_000, 0, 12_000, 150_000],
			[undefined, undefined, 0, 0, 0],
		]);
	});
});

describe("coupons on a line with a vendor price", () => {
	const mug = { mug: { price: 132_000, vendorId: "v1", vendorPrice: 120_000 } };

	it("come out of the shop's part, not the vendor's", async () => {
		const s = store(mug, { feePercent: 3.8 });
		await s.fill(["mug"]);
		expect((await s.coupon("fixed_cart", 5_000)).status).toBe(200);

		expect((await s.checkout()).status).toBe(200);

		expect(paid(s)).toEqual([["v1", 120_000]]);
		expect(s.seen[0]?.platformRemainderMinor).toBe(7_000);
	});

	it.each([
		// 3.8% of (132,000 − 7,263) is 4,740.006, so 4,741 has to be left. 4,737 is not.
		{ off: 7_263, status: 409 },
		// 3.8% of (132,000 − 7,259) is 4,740.158: 4,741 has to be left, and is.
		{ off: 7_259, status: 200 },
	])(
		"may take $off off when the shop must keep a 3.8% payment fee: $status",
		async ({ off, status }) => {
			const s = store(mug, { feePercent: 3.8 });
			await s.fill(["mug"]);

			const applied = await s.coupon("fixed_cart", off);

			expect(applied.status).toBe(status);
			if (status === 409) {
				expect(applied.body.error).toBe(
					"This coupon takes too much off the items in your cart. Remove it, or try another.",
				);
			}
		},
	);

	it("counts the payment fee on delivery too", async () => {
		const s = store(mug, { feePercent: 3.8, shipping: 60_000 });
		await s.fill(["mug"]);

		// 7,000 left; the fee on 127,000 + 60,000 is 7,106.
		expect((await s.coupon("fixed_cart", 5_000)).status).toBe(409);
	});

	it("leaves the cart as it was when it refuses", async () => {
		const s = store(mug, { feePercent: 3.8 });
		await s.fill(["mug"]);
		await s.coupon("percent_cart", 20);

		const session = await s.checkout();

		expect(session.status).toBe(200);
		expect(s.seen[0]?.amount).toBe(132_000);
	});

	it("without a payment fee set, may use up the shop's part but never the vendor's", async () => {
		const s = store(mug);
		await s.fill(["mug"]);
		expect((await s.coupon("fixed_cart", 12_001)).status).toBe(409);
		expect((await s.coupon("fixed_cart", 12_000)).status).toBe(200);

		await s.checkout();

		expect(paid(s)).toEqual([["v1", 120_000]]);
		expect(s.seen[0]?.platformRemainderMinor).toBe(0);
	});

	it("is refused at checkout when the vendor price went up after it was applied", async () => {
		const products: Record<string, Product> = structuredClone(mug);
		const s = store(products, { feePercent: 3.8 });
		await s.fill(["mug"]);
		expect((await s.coupon("fixed_cart", 5_000)).status).toBe(200);
		products.mug!.vendorPrice = 126_000;

		const { status, body } = await s.checkout();

		expect(status).toBe(409);
		expect(body.error).toContain("coupon takes too much off");
		expect(s.seen).toEqual([]);
	});

	it("does not stop a sale without a coupon when the fee is more than the shop's part", async () => {
		const s = store(
			{ mug: { price: 54_000, vendorId: "v1", vendorPrice: 53_000 } },
			{ feePercent: 3.8 },
		);
		await s.fill(["mug"]);

		expect((await s.checkout()).status).toBe(200);
	});

	it("leaves a percentage vendor's coupon alone", async () => {
		const s = store({ mug: { price: 132_000, vendorId: "v1" } }, { feePercent: 3.8 });
		await s.fill(["mug"]);

		expect((await s.coupon("percent_cart", 50)).status).toBe(200);
		await s.checkout();

		expect(paid(s)).toEqual([["v1", 59_400]]);
	});
});

describe("refunds", () => {
	it.each([
		{ name: "all of it", amount: 54_000, status: "refunded" },
		{ name: "part of it", amount: 20_000, status: "partially-refunded" },
	])(
		"give the shopper back $name from the shop, and keep what the vendor was paid",
		async ({ amount, status }) => {
			const s = store({ mug: { price: 54_000, vendorId: "v1", vendorPrice: 49_000 } });
			await s.fill(["mug"]);
			const session = await s.checkout();
			const order = await s.pay(session.body.orderDraftId, 54_000);
			const before = order.sellerSplits;
			expect(before?.[0]?.vendorAmount).toEqual(kes(49_000));

			await refundOrder(s.ctx, {
				orderId: order.id,
				amount: kes(amount),
				idempotencyKey: "refund-1",
			});

			expect(s.refunds.map((r) => r.amount)).toEqual([amount]);
			const after = s.getCol("orders").get(order.id) as unknown as Order;
			expect(after.status).toBe(status as Order["status"]);
			expect(after.sellerSplits).toEqual(before);
		},
	);
});

describe("shoppers never see a vendor price", () => {
	it("in the cart, or in the public variant list", async () => {
		const s = store({
			tee: { price: 132_000, vendorId: "v1", vendorPrice: 121_111, type: "variable" },
		});
		s.variant("m", "tee", 132_000, 121_112);
		await s.fill(["tee", 1, "m"]);
		const { body } = await s.coupon("fixed_cart", 100);
		expect((body.cart as CartState).items).toHaveLength(1);
		expect(JSON.stringify(body)).not.toMatch(/12111[12]|vendorPrice/);

		const listed = (await productsPublicRoutes["products/variants"].handler(
			{ request: new Request("https://shop.example/products/variants?productId=tee") } as never,
			s.ctx,
		)) as Response;
		const text = await listed.text();
		expect(text).toContain("132000");
		expect(text).not.toMatch(/12111[12]|vendorPrice/);
	});
});

describe("saving a vendor price", () => {
	const input = { productId: "p", sku: "s", attributes: { size: "M" } };

	it("keeps it on a variant", () => {
		expect(
			parseVariantWrite({
				...input,
				prices: { KES: { amount: 54_000 } },
				vendorPrices: { kes: { amount: 49_000 } },
			}).vendorPrices,
		).toEqual({ KES: { amount: 49_000 } });
		expect(parseVariantWrite({ ...input, vendorPrices: {} })).not.toHaveProperty("vendorPrices");
	});

	it.each([
		[{ KES: { amount: 54_001 } }, /more than the price/],
		[{ KES: { amount: 0 } }, /more than 0/],
		[{ KES: { amount: 1.5 } }, /whole number/],
	])("refuses %j on a variant sold at 54,000", (vendorPrices, message) => {
		expect(() =>
			parseVariantWrite({ ...input, prices: { KES: { amount: 54_000 } }, vendorPrices }),
		).toThrow(message);
	});

	const save = (content: Record<string, unknown>) =>
		productBeforeSave(
			{ collection: "products", content, isNew: false } as never,
			{} as PluginContext,
		);

	it("refuses one above the product's price, in the fields EmDash sends", async () => {
		const prices = { KES: { amount: 54_000 } };
		await expect(save({ prices, vendor_prices: { KES: { amount: 60_000 } } })).rejects.toThrow(
			/more than the price/,
		);
		// EmDash shows the editor the message of an error with this name only.
		await expect(save({ prices, vendor_prices: { KES: { amount: 0 } } })).rejects.toHaveProperty(
			"name",
			"ContentSaveRejectedError",
		);
		await save({ prices, vendor_prices: { KES: { amount: 49_000 } } });
		await save({ prices, vendor_prices: null });
		await save({ title: "Only the title changed" });
	});

	it("takes the payment fee as a percentage", () => {
		expect(validateSettingsKey("paymentFeePercent", 3.8)).toEqual({ ok: true, value: 3.8 });
		expect(validateSettingsKey("paymentFeePercent", 101).ok).toBe(false);
	});
});
