/**
 * Products with `coming_soon` on are shown but not sold. Hiding Add to cart
 * is the storefront's half; these tests call the routes directly.
 */

import { describe, expect, test } from "bun:test";
import { SUBREQUEST_BUDGET } from "../../src/budget";
import { CART_HEADER } from "../../src/cart";
import { addItemHandler, getCartHandler, updateItemHandler } from "../../src/cart-routes";
import { createCheckoutHandler } from "../../src/checkout";
import type { LiteOrder } from "../../src/orders";
import { type FakeProduct, makeCtx, product } from "../helpers/fake-ctx";
import { addToCart, checkout, countCalls, okStripe, pay, SK, type T, WH } from "../helpers/flow";

const MESSAGE = "This product is coming soon and isn't on sale yet.";

interface Result {
	ok: boolean;
	token?: string;
	cart?: { items: Array<{ lineId: string; productId: string; quantity: number }> };
	error?: { code: string; message: string };
	errors?: Array<{ lineId: string; code: string; message: string }>;
}

function shop(products: FakeProduct[]) {
	return makeCtx({
		settings: { stripeSecretKey: SK, stripeWebhookSecret: WH, cronVersion: 2 },
		products,
		stripe: okStripe,
	});
}

const headers = (token: string) => ({ [CART_HEADER]: token });

const add = async (t: T, productId: string, token?: string) =>
	(await addItemHandler(t.ctx, token ? headers(token) : {}, { productId })) as Result;

const startCheckout = async (t: T, token: string) =>
	(await createCheckoutHandler(t.ctx, headers(token), {})) as Result;

const lines = async (t: T, token: string) =>
	((await getCartHandler(t.ctx, headers(token))) as Result).cart?.items ?? [];

/** The merchant switches the field on after the product was added. */
const announce = (t: T, id: string) => t.products.set(id, product(id, { coming_soon: 1 }));

/** The shopper was refused, nothing was ordered and Stripe was not called. */
function expectRefused(t: T, res: Result, lineIds: Array<string | undefined>) {
	expect(res).toMatchObject({ ok: false, error: { code: "CART_INVALID" } });
	const errors = res.errors ?? [];
	expect(errors.map((e) => e.lineId)).toEqual(lineIds as string[]);
	for (const e of errors) expect(e).toMatchObject({ code: "COMING_SOON", message: MESSAGE });
	expect(t.orders.rows.size).toBe(0);
	expect(t.httpCalls).toHaveLength(0);
}

describe("adding a coming-soon product to the cart", () => {
	// SQLite returns booleans as 1; other databases and hand-written data differ.
	for (const on of [1, true, "1", "true"]) {
		test(`is refused when the field reads ${JSON.stringify(on)}`, async () => {
			const t = shop([product("soon", { coming_soon: on })]);
			expect(await add(t, "soon")).toMatchObject({
				ok: false,
				error: { code: "COMING_SOON", message: MESSAGE },
			});
			expect(t.carts.rows.size).toBe(0);
		});
	}

	for (const off of [undefined, null, 0, false, "0", "false", ""]) {
		test(`is allowed when the field reads ${JSON.stringify(off)}`, async () => {
			const t = shop([product("now", { coming_soon: off })]);
			expect((await add(t, "now")).ok).toBe(true);
		});
	}

	test("a draft stays not found, so its announcement does not leak", async () => {
		const t = shop([{ ...product("draft", { coming_soon: 1 }), status: "draft" }]);
		expect((await add(t, "draft")).error?.code).toBe("PRODUCT_NOT_FOUND");
	});
});

test("a line already in the cart cannot change quantity, but can be removed", async () => {
	const t = shop([product("p")]);
	const token = await addToCart(t, [["p", 1]]);
	const lineId = (await lines(t, token))[0]?.lineId;
	announce(t, "p");
	const update = async (quantity: number) =>
		(await updateItemHandler(t.ctx, headers(token), { lineId, quantity })) as Result;

	expect((await update(2)).error?.code).toBe("COMING_SOON");
	expect((await lines(t, token))[0]?.quantity).toBe(1);
	expect((await update(0)).ok).toBe(true);
	expect(await lines(t, token)).toHaveLength(0);
});

describe("checking out a cart that already holds a coming-soon product", () => {
	test("is refused when the product is read on its own", async () => {
		const t = shop([product("p")]);
		const token = await addToCart(t, [["p", 1]]);
		announce(t, "p");
		expectRefused(t, await startCheckout(t, token), [(await lines(t, token))[0]?.lineId]);
	});

	test("is refused when products are read as a list, naming only that line", async () => {
		const t = shop([product("a"), product("b"), product("c")]);
		const token = await addToCart(t, [
			["a", 1],
			["b", 1],
			["c", 1],
		]);
		announce(t, "b");
		const lineId = (await lines(t, token)).find((l) => l.productId === "b")?.lineId;
		expectRefused(t, await startCheckout(t, token), [lineId]);
	});

	// More products than one list page, so the oldest are read one by one and
	// kept on the cart between requests. Refused wherever the product falls.
	for (const id of ["p0", "p6", "p11"]) {
		test(`is refused when checkout takes several requests (${id} of 12)`, async () => {
			const t = shop(Array.from({ length: 150 }, (_, i) => product(`p${i}`)));
			const ids = Array.from({ length: 12 }, (_, i) => `p${i}`);
			const token = await addToCart(
				t,
				ids.map((p) => [p, 1] as [string, number]),
			);
			announce(t, id);
			let res: Result = { ok: false, error: { code: "CHECKOUT_CONTINUE", message: "" } };
			for (let i = 0; i < 8 && res.error?.code === "CHECKOUT_CONTINUE"; i += 1) {
				const counted = await countCalls(t, () => startCheckout(t, token));
				expect(counted.calls).toBeLessThanOrEqual(SUBREQUEST_BUDGET);
				res = counted.result;
			}
			const lineId = (await lines(t, token)).find((l) => l.productId === id)?.lineId;
			expectRefused(t, res, [lineId]);
		});
	}

	test("says which lines are gone and which are coming soon", async () => {
		const t = shop([product("gone"), product("soon"), product("ok")]);
		const token = await addToCart(t, [
			["gone", 1],
			["soon", 1],
			["ok", 1],
		]);
		t.products.delete("gone");
		announce(t, "soon");
		const res = await startCheckout(t, token);
		const errors = res.errors ?? [];
		expect(errors.map((e) => e.code)).toEqual(["PRODUCT_NOT_FOUND", "COMING_SOON"]);
	});

	test("works once the product goes on sale", async () => {
		const t = shop([product("p")]);
		const token = await addToCart(t, [["p", 1]]);
		announce(t, "p");
		expect((await startCheckout(t, token)).ok).toBe(false);
		t.products.set("p", product("p", { coming_soon: 0 }));
		expect((await startCheckout(t, token)).ok).toBe(true);
	});
});

test("a payment started before the product was announced still becomes an order", async () => {
	const t = shop([product("p")]);
	const co = await checkout(t, await addToCart(t, [["p", 1]]));
	announce(t, "p");
	expect((await pay(t, co)).status).toBe(200);
	const order = (await t.orders.get(co.orderId)) as unknown as LiteOrder;
	expect(order).toMatchObject({ status: "processing", paymentStatus: "paid" });
});
