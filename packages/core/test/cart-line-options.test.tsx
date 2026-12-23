/**
 * A shopper sees which variant they are buying before they pay, not only on
 * the order: in the cart, the checkout summary, the payment page's line names
 * and the abandoned-cart email. Carts and checkouts saved before lines
 * recorded their options are filled in from the variant.
 */

import { afterEach, describe, expect, it } from "bun:test";
import type { RouteContext } from "emdash";
import { renderToStaticMarkup } from "react-dom/server";
import { recoverAbandoned } from "../src/abandoned-cart/recover";
import { DrawerLine } from "../src/astro/islands/CartDrawerIsland";
import { CartRow } from "../src/astro/islands/CartPageIsland";
import { SummaryLines } from "../src/astro/islands/CheckoutSidebarIsland";
import { getCart } from "../src/cart/store";
import { composeReviewRequest } from "../src/emails/review-request";
import { subscriptionProductTitle } from "../src/emails/subscription-started";
import {
	createMockPaymentProvider,
	type InitCheckoutInput,
	registerPaymentProvider,
	resetPaymentProviders,
} from "../src/payment-provider";
import { cartRoutes } from "../src/routes/cart";
import { checkoutRoutes, draftKey } from "../src/routes/checkout";
import type { CartLineItem, CartState, Order, OrderItem } from "../src/types";
import { deliverWebhook, makeRouteContext } from "./helpers/route-harness";

afterEach(() => resetPaymentProviders());

const NAMED = "Event ticket (Size: M, Colour: Black)";
const kes = (amount: number) => ({ currency: "KES", amount });
const address = {
	firstName: "Ada",
	lastName: "Shopper",
	line1: "1 Harbour Road",
	city: "Mombasa",
	region: "",
	postalCode: "80100",
	country: "KE",
};

type Routes = Record<string, { handler: (routeCtx: RouteContext, ctx: never) => unknown }>;

/** A store whose one product is sold as a variant. */
function store() {
	const checkouts: InitCheckoutInput[] = [];
	const mock = createMockPaymentProvider();
	registerPaymentProvider({
		...mock,
		initCheckout: (ctx, input, ...rest) => {
			checkouts.push(input);
			return mock.initCheckout(ctx, input, ...rest);
		},
	});
	const harness = makeRouteContext({
		"settings:paymentProvider": "mock",
		"settings:mockSecretKey": "mock-secret-key",
		"settings:mockWebhookSecret": "test-secret",
		"settings:defaultCurrency": "KES",
	});
	const { ctx, getCol, products } = harness;
	Object.assign(products.get("prod_ticket")?.data ?? {}, {
		title: "Event ticket",
		type: "variable",
	});
	getCol("product_variants").set("m", {
		id: "m",
		productId: "prod_ticket",
		sku: "TICKET-M",
		prices: { KES: { amount: 150_000 } },
		stockQuantity: null,
		weightGrams: null,
		attributes: { Size: "M", Colour: "Black" },
		isActive: true,
		createdAt: "2026-01-01T00:00:00.000Z",
		updatedAt: "2026-01-01T00:00:00.000Z",
	});

	const call = async (
		routes: Routes,
		path: string,
		input: Record<string, unknown> = {},
		{ method = "POST", query = "" } = {},
	) => {
		const res = (await routes[path]?.handler(
			{
				...ctx,
				input,
				request: new Request(`https://shop.example/${path}${query}`, {
					method,
					headers: { Cookie: "dashcommerce_sid=s1" },
				}),
			} as RouteContext,
			ctx as never,
		)) as Response;
		expect(res.status).toBe(200);
		// biome-ignore lint/suspicious/noExplicitAny: route bodies are read loosely in assertions
		return (await res.json()) as any;
	};
	const add = async (): Promise<CartState> =>
		(
			await call(cartRoutes as Routes, "cart/items", {
				productId: "prod_ticket",
				variantId: "m",
				quantity: 1,
			})
		).cart;
	/** Rewrite a saved record's lines as they were before options were recorded. */
	const forgetOptions = async (key: string) => {
		const saved = await ctx.kv.get<CartState & { cart?: CartState }>(key);
		const cart = saved?.cart ?? saved;
		if (!saved || !cart) throw new Error(`nothing saved under ${key}`);
		cart.items = cart.items.map(({ attributes: _a, sku: _s, ...line }) => line);
		await ctx.kv.set(key, saved);
	};
	const startCheckout = async () => {
		const { cart } = await call(cartRoutes as Routes, "cart/contact", {
			email: "shopper@example.com",
			billingAddress: address,
			shippingAddress: address,
		});
		const { orderDraftId } = await call(checkoutRoutes as Routes, "checkout/create-session");
		return { orderDraftId: orderDraftId as string, total: cart.total.amount as number };
	};
	return { ...harness, checkouts, call, add, forgetOptions, startCheckout };
}

describe("the cart", () => {
	it("says which options were added", async () => {
		const cart = await store().add();
		expect(cart.items[0]?.attributes).toEqual({ Size: "M", Colour: "Black" });
	});

	it("keeps them when more are added or the quantity changes", async () => {
		const s = store();
		const { items } = await s.add();
		expect((await s.add()).items[0]).toMatchObject({
			quantity: 2,
			attributes: { Size: "M", Colour: "Black" },
		});
		const { cart } = await s.call(
			cartRoutes as Routes,
			"cart/item",
			{ quantity: 3 },
			{ method: "PATCH", query: `?lineId=${items[0]?.lineId}` },
		);
		expect(cart.items[0]).toMatchObject({
			quantity: 3,
			attributes: { Size: "M", Colour: "Black" },
		});
	});

	it("fills them in for a cart saved before they were recorded", async () => {
		const s = store();
		await s.add();
		await s.forgetOptions("cart:s1");

		const { cart } = await s.call(cartRoutes as Routes, "cart", {}, { method: "GET" });

		expect(cart.items[0].attributes).toEqual({ Size: "M", Colour: "Black" });
	});

	it("still loads when the variant is gone or can't be read", async () => {
		const s = store();
		await s.add();
		await s.forgetOptions("cart:s1");
		s.getCol("product_variants").delete("m");
		expect((await getCart(s.ctx, "s1"))?.items).toHaveLength(1);

		const broken = {
			...s.ctx,
			storage: {
				product_variants: {
					get: async () => {
						throw new Error("database is down");
					},
				},
			},
		} as unknown as typeof s.ctx;
		expect((await getCart(broken, "s1"))?.items).toHaveLength(1);
	});
});

describe("checkout", () => {
	it("names the options on the payment provider's lines", async () => {
		const s = store();
		await s.add();
		await s.startCheckout();
		expect(s.checkouts[0]?.lineItems[0]?.name).toBe(NAMED);
	});

	it("records them on an order whose checkout started before they were saved", async () => {
		const s = store();
		await s.add();
		const { orderDraftId, total } = await s.startCheckout();
		await s.forgetOptions(draftKey(orderDraftId));

		const res = await deliverWebhook(
			s.ctx,
			JSON.stringify({
				id: "evt_1",
				type: "charge.succeeded",
				orderDraftId,
				paymentReference: "pay_1",
				checkoutReference: `mock_ref_${orderDraftId}`,
				amount: total,
				currency: "KES",
			}),
			{ "x-mock-signature": "signed" },
		);

		expect(res.status).toBe(200);
		expect([...s.getCol("order_items").values()]).toMatchObject([
			{ productSku: "TICKET-M", attributes: { Size: "M", Colour: "Black" } },
		]);
	});
});

const line: CartLineItem = {
	lineId: "l1",
	productId: "prod_ticket",
	variantId: "m",
	quantity: 1,
	unitPrice: kes(150_000),
	lineSubtotal: kes(150_000),
	title: "Event ticket",
	attributes: { Size: "M", Colour: "Black" },
	isDigital: false,
};
const { attributes: _attributes, ...plainLine } = line;

describe("where a cart's lines are shown", () => {
	const actions = { pending: false, onQuantity: () => {}, onRemove: () => {} };
	const shown = {
		"the cart page": (it: CartLineItem) => (
			<table>
				<tbody>
					<CartRow line={it} locale="en-US" {...actions} />
				</tbody>
			</table>
		),
		"the cart drawer": (it: CartLineItem) => <DrawerLine line={it} {...actions} />,
		"the checkout summary": (it: CartLineItem) => <SummaryLines items={[it]} locale="en-US" />,
	};
	for (const [place, render] of Object.entries(shown)) {
		it(`${place} names the options`, () => {
			expect(renderToStaticMarkup(render(line))).toContain(`>${NAMED}<`);
		});
		it(`${place} shows the name alone without any`, () => {
			expect(renderToStaticMarkup(render(plainLine))).toContain(">Event ticket<");
		});
	}

	it("the cart's buttons say which line they change", () => {
		for (const place of ["the cart page", "the cart drawer"] as const) {
			const labels = [
				...renderToStaticMarkup(shown[place](line)).matchAll(/aria-label="([^"]+)"/g),
			];
			expect(labels.length).toBeGreaterThanOrEqual(4);
			for (const [, label] of labels) expect(label).toContain(NAMED);
		}
	});
});

describe("the other emails", () => {
	it("the abandoned-cart email names the options, for an older cart too", async () => {
		const s = store();
		const mail: Array<{ text: string; html: string }> = [];
		s.ctx.kv.list = async (prefix = "") =>
			[...s.kvStore]
				.filter(([key]) => key.startsWith(prefix))
				.map(([key, value]) => ({ key, value }));
		Object.assign(s.ctx, {
			plugin: { id: "dashcommerce" },
			site: { name: "Shop" },
			url: (path: string) => `https://shop.example${path}`,
			email: { send: async (message: { text: string; html: string }) => void mail.push(message) },
		});
		await s.add();
		await s.forgetOptions("cart:s1");
		const cart = await s.ctx.kv.get<CartState>("cart:s1");
		await s.ctx.kv.set("cart:s1", {
			...cart,
			customerEmail: "shopper@example.com",
			updatedAt: "2026-01-01T00:00:00.000Z",
		});

		expect((await recoverAbandoned(s.ctx)).sent).toBe(1);

		expect(mail[0]?.text).toContain(`1 × ${NAMED}`);
		expect(mail[0]?.html).toContain(NAMED);
	});

	it("the review request names them, escaped", () => {
		const { text, html } = composeReviewRequest({
			order: { billingAddress: address } as unknown as Order,
			items: [
				{ name: "Logo tee", attributes: { Size: "<b>M</b>" }, isDigital: false },
			] as unknown as OrderItem[],
			siteName: "Shop",
		});
		expect(text).toContain("• Logo tee (Size: <b>M</b>)");
		expect(html).toContain("Logo tee (Size: &lt;b&gt;M&lt;/b&gt;)");
		expect(html).not.toContain("<b>M</b>");
	});

	it("the subscription emails name them, or the product alone if the variant is gone", async () => {
		const { ctx, getCol } = store();
		const sub = { productId: "prod_ticket", variantId: "m" };
		expect(await subscriptionProductTitle(ctx, sub)).toBe(NAMED);
		expect(await subscriptionProductTitle(ctx, { productId: "prod_ticket" })).toBe("Event ticket");
		getCol("product_variants").delete("m");
		expect(await subscriptionProductTitle(ctx, sub)).toBe("Event ticket");
	});
});
