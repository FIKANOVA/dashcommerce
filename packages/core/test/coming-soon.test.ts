/**
 * A product whose `coming_soon` field is on can't be sold, whatever the
 * storefront shows: not added to a cart, not paid for from a cart that
 * already holds it, and not sold at the counter.
 */

import { afterEach, beforeEach, describe, expect, it } from "bun:test";
import type { PluginContext, RouteContext } from "emdash";
import {
	createMockPaymentProvider,
	registerPaymentProvider,
	resetPaymentProviders,
} from "../src/payment-provider";
import sandbox from "../src/sandbox-entry";
import type { CartState } from "../src/types";
import {
	EDITOR_USER,
	deliverWebhook,
	makeRouteContext,
	startCheckout,
	ticketCart,
} from "./helpers/route-harness";

const SID = "sess_coming_soon";
const REFUSED = {
	code: "coming_soon",
	error: "This product is coming soon and isn't on sale yet.",
};

let paymentsStarted = 0;

beforeEach(() => {
	paymentsStarted = 0;
	const provider = createMockPaymentProvider({
		inPerson: { methods: ["phone"], onStart: () => void paymentsStarted++ },
	});
	registerPaymentProvider({
		...provider,
		async initCheckout(...args) {
			paymentsStarted++;
			return provider.initCheckout(...args);
		},
	});
});
afterEach(() => resetPaymentProviders());

type Harness = ReturnType<typeof makeRouteContext>;

function shop(settings: Record<string, unknown> = {}): Harness {
	return makeRouteContext({
		"settings:paymentProvider": "mock",
		"settings:mockSecretKey": "test-key",
		"settings:mockWebhookSecret": "test-secret",
		"settings:defaultCurrency": "KES",
		"settings:storeCountry": "KE",
		"settings:counterSalesEnabled": true,
		...settings,
	});
}

/** Change fields of a product, as the merchant would in the admin. */
function edit({ products }: Harness, id: string, data: Record<string, unknown>): void {
	const product = products.get(id);
	if (!product) throw new Error(`no product ${id}`);
	product.data = { ...product.data, ...data };
}

/** A priced bundle of `children` (ids or slugs). */
function addBundle({ products }: Harness, children: unknown): void {
	products.set("prod_bundle", {
		id: "prod_bundle",
		status: "published",
		data: {
			title: "Matchday bundle",
			type: "grouped",
			prices: { KES: { amount: 200000 } },
			manage_stock: false,
			is_virtual: true,
			child_product_ids: children,
		},
	});
}

async function call(
	ctx: PluginContext,
	route: string,
	input: Record<string, unknown> = {},
	method = "POST",
) {
	const routeCtx = {
		...ctx,
		input,
		user: EDITOR_USER,
		request: new Request(`https://shop.example/${route}`, {
			method,
			headers: { Cookie: `dashcommerce_sid=${SID}` },
		}),
	} as unknown as RouteContext;
	const res = (await sandbox.routes[route].handler(routeCtx, ctx)) as Response;
	return { status: res.status, body: (await res.json()) as Record<string, unknown> };
}

const add = (ctx: PluginContext, productId: string, extra: Record<string, unknown> = {}) =>
	call(ctx, "cart/items", { productId, quantity: 1, ...extra });

/** A saved cart holding one of `productId`. */
async function saveCart(ctx: PluginContext, productId = "prod_ticket"): Promise<void> {
	const cart = ticketCart(SID);
	await ctx.kv.set(`cart:${SID}`, {
		...cart,
		items: cart.items.map((item) => ({ ...item, productId })),
	});
}

const savedItems = (kvStore: Map<string, unknown>) =>
	(kvStore.get(`cart:${SID}`) as CartState | undefined)?.items ?? [];

describe("adding a coming-soon product to a cart", () => {
	// SQLite hands a boolean field back as 1.
	for (const value of [true, 1]) {
		it(`is refused with a message for the shopper (stored as ${value})`, async () => {
			const harness = shop();
			edit(harness, "prod_ticket", { coming_soon: value });

			const res = await add(harness.ctx, "prod_ticket");

			expect(res).toEqual({ status: 409, body: REFUSED });
			expect(savedItems(harness.kvStore)).toEqual([]);
		});
	}

	for (const value of [undefined, null, false, 0]) {
		it(`goes ahead when the field is ${value}`, async () => {
			const harness = shop();
			if (value !== undefined) edit(harness, "prod_ticket", { coming_soon: value });

			expect((await add(harness.ctx, "prod_ticket")).status).toBe(200);
			expect(savedItems(harness.kvStore)).toHaveLength(1);
		});
	}

	it("is refused for a subscription", async () => {
		const harness = shop();
		edit(harness, "prod_ticket", {
			type: "subscription",
			subscription_config: { interval: "month", intervalCount: 1 },
			coming_soon: true,
		});

		expect(await add(harness.ctx, "prod_ticket")).toEqual({ status: 409, body: REFUSED });
	});

	it("is refused for a variable product before a variant is asked for", async () => {
		const harness = shop();
		edit(harness, "prod_ticket", { type: "variable", coming_soon: true });

		expect(await add(harness.ctx, "prod_ticket")).toEqual({ status: 409, body: REFUSED });
	});
});

describe("a grouped product", () => {
	it("is refused while one of its children is coming soon", async () => {
		const harness = shop();
		addBundle(harness, ["prod_mug", "prod_ticket"]);
		edit(harness, "prod_ticket", { coming_soon: true });

		expect(await add(harness.ctx, "prod_bundle")).toEqual({ status: 409, body: REFUSED });
	});

	it("is refused when the child is listed by slug, as the demo catalogue does", async () => {
		const harness = shop();
		addBundle(harness, JSON.stringify(["matchday-ticket"]));
		edit(harness, "prod_ticket", { coming_soon: true });
		Object.assign(harness.products.get("prod_ticket") ?? {}, { slug: "matchday-ticket" });

		expect(await add(harness.ctx, "prod_bundle")).toEqual({ status: 409, body: REFUSED });
	});

	it("sells when no child is coming soon, or its children can't be read", async () => {
		const harness = shop();
		for (const children of [["prod_mug", "prod_ticket"], ["prod_gone"], "prod_mug", [null], null]) {
			addBundle(harness, children);
			expect((await add(harness.ctx, "prod_bundle")).status).toBe(200);
		}
	});

	it("doesn't stop its other children being sold on their own", async () => {
		const harness = shop();
		addBundle(harness, ["prod_mug", "prod_ticket"]);
		edit(harness, "prod_ticket", { coming_soon: true });

		expect((await add(harness.ctx, "prod_mug")).status).toBe(200);
	});
});

describe("checking out a cart that already holds a coming-soon product", () => {
	const refusal = (productId: string) => ({
		status: 409,
		body: {
			error: "Cart validation failed",
			errors: [{ lineId: "line_1", productId, reason: "not on sale yet" }],
		},
	});
	const heldOrDrafted = (kvStore: Map<string, unknown>) =>
		[...kvStore.keys()].filter((key) => /^(draft|lock):/.test(key));

	it("is refused at create-session, before any payment starts", async () => {
		const harness = shop();
		await saveCart(harness.ctx);
		edit(harness, "prod_ticket", { coming_soon: true });

		const res = await call(harness.ctx, "checkout/create-session");

		expect(res).toEqual(refusal("prod_ticket"));
		expect(paymentsStarted).toBe(0);
		expect(heldOrDrafted(harness.kvStore)).toEqual([]);
	});

	it("is refused at create-intent, before Stripe is asked", async () => {
		// The harness throws on any outbound request.
		const harness = shop({
			"settings:paymentProvider": "stripe",
			"settings:checkoutMode": "embedded",
			"settings:stripeSecretKey": "sk_test_coming_soon",
		});
		await saveCart(harness.ctx);
		edit(harness, "prod_ticket", { coming_soon: true });

		const res = await call(harness.ctx, "checkout/create-intent");

		expect(res).toEqual(refusal("prod_ticket"));
		expect(heldOrDrafted(harness.kvStore)).toEqual([]);
	});

	it("is refused for a bundle whose child is coming soon", async () => {
		const harness = shop();
		addBundle(harness, ["prod_mug"]);
		await saveCart(harness.ctx, "prod_bundle");
		edit(harness, "prod_mug", { coming_soon: true });

		expect(await call(harness.ctx, "checkout/create-session")).toEqual(refusal("prod_bundle"));
	});

	it("still makes the order when the shopper was already paying", async () => {
		const harness = shop();
		const draftId = await startCheckout(harness.ctx, SID);
		edit(harness, "prod_ticket", { coming_soon: true });

		const webhook = await deliverWebhook(
			harness.ctx,
			JSON.stringify({
				id: "evt_coming_soon",
				type: "charge.succeeded",
				orderDraftId: draftId,
				paymentReference: "pay_coming_soon",
				checkoutReference: `mock_ref_${draftId}`,
				amount: 150000,
				currency: "KES",
			}),
			{ "x-mock-signature": "signed" },
		);

		expect(webhook.status).toBe(200);
		expect(harness.getCol("orders").size).toBe(1);
	});
});

describe("counter sales", () => {
	const sell = (ctx: PluginContext, productId: string) =>
		call(ctx, "admin/counter/sale", {
			lines: [{ productId, quantity: 1 }],
			method: { type: "phone", phone: "+254712345678" },
		});
	const listed = async (ctx: PluginContext) => {
		const res = await call(ctx, "admin/counter/products", {}, "GET");
		return (res.body.items as Array<{ productId: string }>).map((item) => item.productId);
	};

	it("refuses a coming-soon product by name and leaves it out of the list", async () => {
		const harness = shop();
		expect(await listed(harness.ctx)).toContain("prod_mug");
		edit(harness, "prod_mug", { coming_soon: true });

		const res = await sell(harness.ctx, "prod_mug");

		expect(res.status).toBe(409);
		expect(res.body.error).toMatchObject({
			message: "Club mug is coming soon and isn't on sale yet.",
		});
		expect(paymentsStarted).toBe(0);
		expect(await listed(harness.ctx)).not.toContain("prod_mug");
	});

	it("treats a bundle with a coming-soon child the same way", async () => {
		const harness = shop();
		addBundle(harness, ["prod_mug"]);
		expect(await listed(harness.ctx)).toContain("prod_bundle");
		edit(harness, "prod_mug", { coming_soon: true });

		const res = await sell(harness.ctx, "prod_bundle");

		expect(res.status).toBe(409);
		expect(res.body.error).toMatchObject({
			message: "Matchday bundle is coming soon and isn't on sale yet.",
		});
		expect(await listed(harness.ctx)).not.toContain("prod_bundle");
	});

	it("doesn't offer a currency only a coming-soon product is priced in", async () => {
		const harness = shop({ "settings:enabledCurrencies": ["KES", "USD"] });
		const currencies = async () =>
			(await call(harness.ctx, "admin/counter/setup", {}, "GET")).body.currencies;
		edit(harness, "prod_mug", { prices: { USD: { amount: 900 } } });
		expect(await currencies()).toEqual(["KES", "USD"]);

		edit(harness, "prod_mug", { coming_soon: true });

		expect(await currencies()).toEqual(["KES"]);
	});
});
