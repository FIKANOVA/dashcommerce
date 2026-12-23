/**
 * Shoppers are only offered currencies the shop can take payment in: turned
 * on in Settings, taken by the payment provider, and used by a product price.
 */

import { afterEach, beforeEach, describe, expect, it } from "bun:test";
import type { PluginContext, RouteContext } from "emdash";
import { shopperCurrency } from "../src/astro/currency";
import {
	createMockPaymentProvider,
	registerPaymentProvider,
	resetPaymentProviders,
} from "../src/payment-provider";
import { cartRoutes } from "../src/routes/cart";
import { configCheckRoutes } from "../src/routes/config-check";
import { makeRouteContext } from "./helpers/route-harness";

beforeEach(() => {
	registerPaymentProvider(
		createMockPaymentProvider({ id: "acme", supportedCurrencies: ["KES", "NGN", "USD"] }),
	);
});
afterEach(() => resetPaymentProviders());

const SHOP = {
	"settings:paymentProvider": "acme",
	"settings:defaultCurrency": "USD",
	"settings:enabledCurrencies": ["USD", "KES", "EUR", "UGX"],
	"settings:currencyByCountry": { KE: "KES", UG: "UGX" },
};

const from = (country: string) =>
	new Request("http://test/cart", { headers: { "cf-ipcountry": country } });

async function picker(settings: Record<string, unknown>, products?: unknown[]) {
	const { ctx } = makeRouteContext(settings);
	const content = products && { list: async () => ({ items: products }) };
	const res = (await configCheckRoutes["config-check"].handler(
		{ request: new Request("http://test/config-check") } as unknown as RouteContext,
		{ ...ctx, content } as unknown as PluginContext,
	)) as Response;
	return (await res.json()) as { enabledCurrencies: string[]; defaultCurrency: string | null };
}

async function cartCurrency(settings: Record<string, unknown>, request: Request) {
	const { ctx } = makeRouteContext(settings);
	const res = (await cartRoutes.cart.handler(
		{ input: {}, request } as unknown as RouteContext,
		ctx,
	)) as Response;
	return ((await res.json()) as { cart: { currency: string } }).cart.currency;
}

const product = (currency: string, status = "published") => ({
	id: `p-${currency}`,
	status,
	data: { title: currency, type: "simple", prices: { [currency]: { amount: 100 } } },
});

describe("the currency picker's list", () => {
	it("leaves out currencies the payment provider doesn't take", async () => {
		expect((await picker(SHOP)).enabledCurrencies).toEqual(["USD", "KES"]);
	});

	it("leaves out currencies no published product is priced in", async () => {
		const body = await picker(SHOP, [product("USD"), product("KES", "draft")]);
		expect(body.enabledCurrencies).toEqual(["USD"]);
	});

	it("keeps the list when no product has a price yet", async () => {
		expect((await picker(SHOP, [])).enabledCurrencies).toEqual(["USD", "KES"]);
	});

	it("keeps the list when the provider takes none of it, or isn't registered", async () => {
		const enabled = ["EUR", "UGX"];
		for (const provider of ["acme", "ghost"]) {
			const body = await picker({
				...SHOP,
				"settings:paymentProvider": provider,
				"settings:enabledCurrencies": enabled,
			});
			expect(body.enabledCurrencies).toEqual(enabled);
		}
	});
});

describe("a new visitor's currency", () => {
	it("is their country's when the provider takes it", async () => {
		expect(await cartCurrency(SHOP, from("KE"))).toBe("KES");
	});

	it("is the default when the provider doesn't take their country's", async () => {
		expect(await cartCurrency(SHOP, from("UG"))).toBe("USD");
	});

	it("is one the provider takes when it doesn't take the default", async () => {
		const settings = { ...SHOP, "settings:defaultCurrency": "EUR" };
		expect(await cartCurrency(settings, from("DE"))).toBe("USD");
		expect((await picker(settings)).defaultCurrency).toBe("USD");
	});

	it("is the same on pages as in the cart", async () => {
		const read = async (key: string) => (SHOP as Record<string, unknown>)[`settings:${key}`];
		const cookies = { get: () => undefined };
		expect(await shopperCurrency(cookies, read, from("KE"))).toBe("KES");
		expect(await shopperCurrency(cookies, read, from("UG"))).toBe("USD");
	});
});

describe("switching currency", () => {
	it("refuses one the provider doesn't take", async () => {
		const { ctx } = makeRouteContext(SHOP);
		const to = async (currency: string) =>
			(
				(await cartRoutes["cart/currency"].handler(
					{ input: { currency }, request: from("KE") } as unknown as RouteContext,
					ctx,
				)) as Response
			).status;
		expect(await to("EUR")).toBe(400);
		expect(await to("USD")).toBe(200);
	});
});
