import { afterEach, describe, expect, it } from "bun:test";
import type { RouteContext } from "emdash";
import {
	type InitCheckoutInput,
	createMockPaymentProvider,
	registerPaymentProvider,
	resetPaymentProviders,
} from "../src/payment-provider";
import { adminApiRoutes } from "../src/routes/admin-api";
import { cartRoutes } from "../src/routes/cart";
import { checkoutRoutes } from "../src/routes/checkout";
import type { CartState, Order, Vendor, VendorShippingRule } from "../src/types";
import { parseShippingRules } from "../src/vendors/shipping";
import { ADMIN_USER, deliverWebhook, makeRouteContext } from "./helpers/route-harness";

afterEach(() => resetPaymentProviders());

const MOCK = {
	"settings:paymentProvider": "mock",
	"settings:mockSecretKey": "mock-secret-key",
	"settings:mockWebhookSecret": "test-secret",
};
const STRIPE = { "settings:stripeSecretKey": "sk_test_x" };
const CONNECT = { ...STRIPE, "settings:connectEnabled": true };
const PRICE = 150_000;

const kes = (amount: number) => ({ currency: "KES", amount });
const toKenya = (fee: number): VendorShippingRule[] => [{ countries: ["KE"], fee: { KES: fee } }];
const address = (country: string) => ({
	firstName: "Ada",
	lastName: "Shopper",
	line1: "1 Road",
	city: "Town",
	region: "",
	postalCode: "",
	country,
});

/** A vendor who is ready to sell on Stripe Connect and on the mock provider. */
function vendor(id: string, shippingRules?: VendorShippingRule[]): Vendor {
	return {
		id,
		name: `Vendor ${id}`,
		email: `${id}@example.com`,
		onboardingStatus: "active",
		platformFeePercent: 0,
		detailsSubmitted: true,
		chargesEnabled: true,
		payoutsEnabled: true,
		stripeAccountId: `acct_${id}`,
		paymentAccounts: {
			mock: { accountReference: `RS_${id}`, status: "active", updatedAt: "2026-01-01T00:00:00Z" },
		},
		...(shippingRules ? { shippingRules } : {}),
		createdAt: "2026-01-01T00:00:00Z",
		updatedAt: "2026-01-01T00:00:00Z",
	};
}

type Routes = Record<string, { handler: (routeCtx: RouteContext, ctx: never) => unknown }>;

/**
 * A store selling the ticket as a physical product: `prod_ticket` is the
 * platform's own, `prod_ticket:<vendorId>` belongs to that vendor. Ids added
 * to `digital` stay digital.
 */
function store(
	kv: Record<string, unknown>,
	vendors: Vendor[],
	fetchImpl?: Parameters<typeof makeRouteContext>[1],
) {
	const seen: InitCheckoutInput[] = [];
	const mock = createMockPaymentProvider();
	registerPaymentProvider({
		...mock,
		capabilities: { splits: true },
		async initCheckout(ctx, input, creds) {
			seen.push(input);
			return mock.initCheckout(ctx, input, creds);
		},
	});
	const harness = makeRouteContext(
		{ "settings:defaultCurrency": "KES", "settings:enabledCurrencies": ["KES", "USD"], ...kv },
		fetchImpl,
	);
	const { ctx, getCol, kvStore } = harness;
	const digital = new Set<string>();
	const getProduct = ctx.content!.get.bind(ctx.content);
	ctx.content!.get = async (...args) => {
		const product = await getProduct(...args);
		return product && { ...product, data: { ...product.data, is_virtual: digital.has(args[1]) } };
	};
	for (const v of vendors) getCol("vendors").set(v.id, v);

	const call = async (
		routes: Routes,
		path: string,
		input: Record<string, unknown> = {},
		method = "POST",
	) => {
		const res = (await routes[path.split("?")[0]!]!.handler(
			{
				...ctx,
				input,
				request: new Request(`https://shop.example/${path}`, {
					method,
					headers: { Cookie: "dashcommerce_sid=s1" },
				}),
			} as RouteContext,
			ctx as never,
		)) as Response;
		// biome-ignore lint/suspicious/noExplicitAny: route bodies are read loosely in assertions
		return { status: res.status, body: (await res.json()) as any };
	};
	return {
		...harness,
		seen,
		digital,
		call,
		add: (productId: string) => call(cartRoutes as Routes, "cart/items", { productId }),
		/** Email plus the same billing and shipping address in `country`. */
		shipTo: (country: string) =>
			call(cartRoutes as Routes, "cart/contact", {
				email: "shopper@example.com",
				billingAddress: address(country),
				shippingAddress: address(country),
			}),
		cart: (path: string, input?: Record<string, unknown>, method?: string) =>
			call(cartRoutes as Routes, path, input, method),
		createSession: () => call(checkoutRoutes as Routes, "checkout/create-session"),
		createIntent: () => call(checkoutRoutes as Routes, "checkout/create-intent"),
		reserved: () =>
			[...kvStore.keys()].filter((key) => key.startsWith("draft:") || key.startsWith("lock:")),
	};
}

/** Made-up fees: Westlands 200, Nairobi City 350, Mombasa 600, anywhere else 900. */
const PLACES: VendorShippingRule = {
	countries: ["KE"],
	fee: { KES: 900 },
	places: [
		{ region: "30", fee: { KES: 350 } },
		{ region: "30", area: "Westlands", fee: { KES: 200 } },
		{ region: "28", fee: { KES: 600 } },
	],
};
/** The same places, and nowhere else. */
const ONLY_PLACES: VendorShippingRule = { ...PLACES, fee: {} };

type Shop = ReturnType<typeof store>;
const locate = async (s: Shop, region: string, area?: string) =>
	(
		await s.cart("cart/shipping-location", {
			country: "KE",
			region,
			...(area === undefined ? {} : { area }),
		})
	).body.cart as CartState;
const withItem = async (rules: VendorShippingRule[], kv: Record<string, unknown> = MOCK) => {
	const s = store(kv, [vendor("v1", rules)]);
	expect((await s.add("prod_ticket:v1")).status).toBe(200);
	return s;
};
const feeOf = (cart: CartState) => cart.vendorShipping?.[0]?.amount.amount;

describe("a vendor's fee by place", () => {
	it("takes the area first, then the county, then everywhere else, in any list order", async () => {
		for (const places of [PLACES.places!, [...PLACES.places!].reverse()]) {
			resetPaymentProviders();
			const s = await withItem([{ ...PLACES, places }]);
			expect(feeOf(await locate(s, "30", "Westlands"))).toBe(200);
			expect(feeOf(await locate(s, "30", ""))).toBe(350);
			expect(feeOf(await locate(s, "28", ""))).toBe(600);
			expect(feeOf(await locate(s, "43", ""))).toBe(900);
		}
	});

	it("doesn't let spelling change the price", async () => {
		const s = await withItem([PLACES]);
		for (const area of ["westlands", " Westlands ", "WESTLANDS", "Wéstlands"]) {
			expect(feeOf(await locate(s, "30", area))).toBe(200);
		}
		for (const region of ["30", "KE-30", "Nairobi", "nairobi city", "Nairobi County"]) {
			expect(feeOf(await locate(s, region, "Westlands"))).toBe(200);
		}
	});

	it("matches an area only in its own county", async () => {
		const s = await withItem([PLACES]);
		expect(feeOf(await locate(s, "28", "Westlands"))).toBe(600);
	});

	it("names the place the fee came from", async () => {
		const s = await withItem([PLACES]);
		const place = async (region: string, area: string) =>
			(await locate(s, region, area)).vendorShipping?.[0]?.place;
		expect(await place("30", "westlands")).toBe("Westlands, Nairobi City");
		expect(await place("30", "Karen")).toBe("Nairobi City");
		expect(await place("43", "Lodwar")).toBe("Turkana (everywhere else)");
	});

	it("follows a changed address, into the total", async () => {
		const s = await withItem([PLACES]);
		expect((await locate(s, "30", "Westlands")).total.amount).toBe(PRICE + 200);
		expect((await locate(s, "28", "")).total.amount).toBe(PRICE + 600);
	});

	it("gives an old country-only rule the same fee, with and without a county", async () => {
		const s = await withItem(toKenya(300));
		expect(feeOf(await locate(s, ""))).toBe(300);
		const nairobi = await locate(s, "30", "Westlands");
		expect(nairobi.vendorShipping).toEqual([
			{ vendorId: "v1", vendorName: "Vendor v1", amount: kes(300) },
		]);
	});

	it("gives each vendor their own fee for one address", async () => {
		const s = store(MOCK, [
			vendor("v1", [PLACES]),
			vendor("v2", [
				{
					countries: ["KE"],
					fee: { KES: 70 },
					places: [{ region: "30", area: "Karen", fee: { KES: 50 } }],
				},
			]),
		]);
		await s.add("prod_ticket:v1");
		await s.add("prod_ticket:v2");
		const cart = await locate(s, "30", "Westlands");
		expect(cart.vendorShipping?.map((fee) => fee.amount.amount)).toEqual([200, 70]);
	});

	it("takes a vendor's free-shipping coupon and tax as a country fee does", async () => {
		const s = await withItem([PLACES], {
			...MOCK,
			"settings:flatTaxRatePercent": 10,
			"settings:taxAppliesToShipping": true,
		});
		expect((await locate(s, "28", "")).taxTotal.amount).toBe((PRICE + 600) / 10);
	});
});

describe("a place the vendor has no fee for", () => {
	it("is refused when everywhere else is empty, never charged zero", async () => {
		const s = await withItem([ONLY_PLACES]);
		await s.shipTo("KE");
		const cart = await locate(s, "43", "");
		expect(cart.unshippableLineIds).toHaveLength(1);
		expect(cart.vendorShipping).toBeUndefined();
		const refused = await s.createSession();
		expect(refused.status).toBe(409);
		expect(refused.body.code).toBe("vendor_does_not_ship");
		expect(s.seen).toEqual([]);

		expect(feeOf(await locate(s, "30", "Westlands"))).toBe(200);
	});

	it("doesn't fall back to a wider fee when the place has none in the cart's currency", async () => {
		const s = await withItem([
			{
				countries: ["KE"],
				fee: { KES: 900 },
				places: [
					{ region: "30", fee: { KES: 350 } },
					{ region: "30", area: "Karen", fee: { USD: 5 } },
				],
			},
		]);
		const cart = await locate(s, "30", "Karen");
		expect(cart.unshippableLineIds).toHaveLength(1);
		expect(cart.vendorShipping).toBeUndefined();
	});
});

describe("paying before the county is known", () => {
	it("is refused on both checkout routes, with nothing charged or reserved", async () => {
		for (const region of ["", "Atlantis"]) {
			resetPaymentProviders();
			const hosted = await withItem([PLACES]);
			await hosted.shipTo("KE");
			const cart = await locate(hosted, region);
			expect(cart.vendorShipping).toBeUndefined();
			expect(cart.unshippableLineIds).toBeUndefined();
			expect(cart.vendorRegionNeeded).toEqual({ country: "KE", label: "County" });
			const session = await hosted.createSession();
			expect(session.status).toBe(409);
			expect(session.body.code).toBe("shipping_location_required");
			expect(session.body.error).toBe("Choose your county before paying.");
			expect(hosted.seen).toEqual([]);
			expect(hosted.reserved()).toEqual([]);

			resetPaymentProviders();
			const embedded = await withItem([PLACES], CONNECT);
			await embedded.shipTo("KE");
			await locate(embedded, region);
			const intent = await embedded.createIntent();
			expect(intent.status).toBe(409);
			expect(intent.body.code).toBe("shipping_location_required");
			expect(embedded.reserved()).toEqual([]);
		}
	});

	it("is allowed again once the county is chosen", async () => {
		const s = await withItem([PLACES]);
		await s.shipTo("KE");
		expect((await locate(s, "30", "Westlands")).vendorRegionNeeded).toBeUndefined();
		expect((await s.createSession()).status).toBe(200);
		expect(s.seen[0]?.amount).toBe(PRICE + 200);
	});
});

describe("the fee at payment", () => {
	it("is read again from the vendor, and a new total is shown first", async () => {
		const s = await withItem([PLACES]);
		await s.shipTo("KE");
		await locate(s, "30", "Westlands");
		const dearer = { ...PLACES, places: [{ region: "30", area: "Westlands", fee: { KES: 250 } }] };
		s.getCol("vendors").set("v1", vendor("v1", [dearer]) as never);

		const changed = await s.createSession();
		expect(changed.status).toBe(409);
		expect(changed.body.code).toBe("cart_totals_changed");
		expect(changed.body.cart.shippingTotal.amount).toBe(250);
		expect(s.seen).toEqual([]);
		expect((await s.createSession()).status).toBe(200);
		expect(s.seen[0]?.amount).toBe(PRICE + 250);
	});

	it("ignores a fee edited on the stored cart", async () => {
		const s = await withItem([PLACES]);
		await s.shipTo("KE");
		const cart = await locate(s, "28", "");
		await s.ctx.kv.set("cart:s1", {
			...cart,
			vendorShipping: [{ ...cart.vendorShipping![0]!, amount: kes(1) }],
			shippingTotal: kes(1),
			total: kes(PRICE + 1),
		});
		const changed = await s.createSession();
		expect(changed.body.code).toBe("cart_totals_changed");
		expect(changed.body.cart.total.amount).toBe(PRICE + 600);
	});

	it("goes to the vendor in full, and the order records the place", async () => {
		const s = store(MOCK, [{ ...vendor("v1", [PLACES]), platformFeePercent: 10 }]);
		await s.add("prod_ticket:v1");
		await s.shipTo("KE");
		await locate(s, "30", "Westlands");
		const session = await s.createSession();
		expect(session.status).toBe(200);
		const amount = PRICE + 200;
		expect(s.seen[0]?.amount).toBe(amount);
		// The platform's 10% comes off the goods, never off the delivery fee.
		expect(s.seen[0]?.allocations?.map((a) => a.amountMinor)).toEqual([PRICE * 0.9 + 200]);
		const paid = await deliverWebhook(
			s.ctx,
			JSON.stringify({
				id: "evt_places",
				type: "charge.succeeded",
				orderDraftId: session.body.orderDraftId,
				paymentReference: "pay_places",
				checkoutReference: `mock_ref_${session.body.orderDraftId}`,
				amount,
				currency: "KES",
			}),
			{ "x-mock-signature": "signed" },
		);
		expect(paid.status).toBe(200);
		const [order] = [...s.getCol("orders").values()] as unknown as Order[];
		expect(order?.vendorShipping).toEqual([
			{
				vendorId: "v1",
				vendorName: "Vendor v1",
				amount: kes(200),
				place: "Westlands, Nairobi City",
			},
		]);
	});
});

describe("cart/shipping-regions with a vendor's places", () => {
	it("lists every county, so no choice is left as elsewhere, and the vendor's areas", async () => {
		const s = await withItem([PLACES]);
		s.getCol("shipping_zones").set("z", {
			name: "Nairobi",
			order: 0,
			locations: [{ country: "KE", regions: ["30"], areas: ["westlands", "Kilimani"] }],
		});
		const { body } = await s.cart("cart/shipping-regions", {}, "GET");
		expect(body.countries.KE.label).toBe("County");
		expect(body.countries.KE.regions).toHaveLength(47);
		expect(body.countries.KE.complete).toBe(true);
		expect(body.areas.KE.regions["30"]).toEqual(["Kilimani", "westlands"]);
	});

	it("is unchanged for a cart whose vendors charge by country, and for no cart", async () => {
		const s = store(MOCK, [vendor("v1", toKenya(300)), vendor("v2", [PLACES])]);
		const empty = { countries: {}, areas: {} };
		expect((await s.cart("cart/shipping-regions", {}, "GET")).body).toEqual(empty);
		await s.add("prod_ticket:v1");
		expect((await s.cart("cart/shipping-regions", {}, "GET")).body).toEqual(empty);
	});
});

describe("cart/delivery with a vendor's places", () => {
	const destinations = async (s: Shop) =>
		(await s.cart("cart/delivery", {}, "GET")).body.destinations;

	it("covers the country when everywhere else has a fee", async () => {
		expect(await destinations(await withItem([PLACES]))).toEqual([
			{ country: "KE", anyRegion: true, regions: ["28", "30"], excludedRegions: [] },
		]);
	});

	it("lists only the counties served when it has none", async () => {
		expect(await destinations(await withItem([ONLY_PLACES]))).toEqual([
			{ country: "KE", anyRegion: false, regions: ["28", "30"], excludedRegions: [] },
		]);
	});

	it("needs every vendor, and the platform for its own lines, to serve a county", async () => {
		const s = store(MOCK, [
			vendor("v1", [ONLY_PLACES]),
			vendor("v2", [{ countries: ["KE"], fee: {}, places: [{ region: "30", fee: { KES: 10 } }] }]),
		]);
		await s.add("prod_ticket:v1");
		await s.add("prod_ticket:v2");
		const nairobi = [{ country: "KE", anyRegion: false, regions: ["30"], excludedRegions: [] }];
		expect(await destinations(s)).toEqual(nairobi);

		s.getCol("shipping_zones").set("ke", {
			name: "Kenya",
			order: 0,
			locations: [{ country: "KE" }],
		});
		s.getCol("shipping_methods").set("courier", {
			title: "Courier",
			enabled: true,
			zoneId: "ke",
			config: { type: "flat_rate", amount: kes(500) },
		});
		await s.add("prod_ticket");
		expect(await destinations(s)).toEqual(nairobi);
	});
});

describe("saving a vendor's places", () => {
	const save = async (s: Shop, shippingRules: unknown) => {
		const res = (await adminApiRoutes["admin/vendors/item"]!.handler(
			{
				request: new Request("http://test/admin/vendors/item?id=v1", { method: "PATCH" }),
				input: { shippingRules },
				user: ADMIN_USER,
			} as unknown as RouteContext,
			s.ctx,
		)) as Response;
		return { status: res.status, body: (await res.json()) as { error?: string } };
	};

	it("stores them tidied, with the county as its code", async () => {
		const s = store(MOCK, [vendor("v1")]);
		const rule = {
			countries: ["KE"],
			fee: {},
			places: [
				{ region: "Nairobi", area: "  Upper   Hill ", fee: { KES: 200 } },
				{ region: "28", area: "", fee: { KES: 0 }, extra: 1 },
			],
		};
		expect((await save(s, [rule])).status).toBe(200);
		expect((s.getCol("vendors").get("v1") as unknown as Vendor).shippingRules).toEqual([
			{
				countries: ["KE"],
				fee: {},
				places: [
					{ region: "30", area: "Upper Hill", fee: { KES: 200 } },
					{ region: "28", fee: { KES: 0 } },
				],
			},
		]);
	});

	const place = (over: Record<string, unknown> = {}) => ({
		region: "30",
		area: "Westlands",
		fee: { KES: 1 },
		...over,
	});
	it.each([
		["places that are not a list", { places: "Westlands" }, "places must be a list"],
		["places in two countries", { countries: ["KE", "UG"], places: [place()] }, "one country only"],
		[
			"a country with no list of regions",
			{ countries: ["AQ"], places: [place()] },
			"AQ has no list of regions",
		],
		["an unknown county", { places: [place({ region: "Nairoby" })] }, '"Nairoby" is not a county'],
		["a missing county", { places: [place({ region: undefined })] }, "is not a county"],
		[
			"a place twice",
			{ places: [place(), place({ area: " westlands " })] },
			"westlands, Nairobi City is listed more than once",
		],
		[
			"a county twice",
			{ places: [place({ area: undefined }), place({ area: "" })] },
			"Nairobi City is listed more than once",
		],
		["a long area", { places: [place({ area: "x".repeat(81) })] }, "at most 80 characters"],
		["markup in an area", { places: [place({ area: "<b>" })] }, "plain text"],
		["an area that is not text", { places: [place({ area: 5 })] }, "area must be text"],
		["a place with no fee", { places: [place({ fee: {} })] }, "place 1 needs at least one fee"],
		["a negative fee", { places: [place({ fee: { KES: -1 } })] }, "whole number"],
		["a currency the store lacks", { places: [place({ fee: { EUR: 1 } })] }, "EUR is not one of"],
		["neither a fee nor places", { fee: {}, places: [] }, "at least one fee"],
	])("refuses %s", async (_what, over, message) => {
		const s = store(MOCK, [vendor("v1", toKenya(300))]);
		const res = await save(s, [{ countries: ["KE"], fee: { KES: 1 }, ...over }]);
		expect(res.status).toBe(400);
		expect(res.body.error).toContain(message);
		expect((s.getCol("vendors").get("v1") as unknown as Vendor).shippingRules).toEqual(
			toKenya(300),
		);
	});

	it("allows 300 places for one vendor and no more", () => {
		const places = (n: number) => Array.from({ length: n }, (_, i) => place({ area: `Area ${i}` }));
		const parse = (n: number) =>
			parseShippingRules([{ countries: ["KE"], fee: {}, places: places(n) }], ["KES"]);
		expect("rules" in parse(300)).toBe(true);
		expect(parse(301)).toEqual({ error: "A vendor can have up to 300 places" });
	});
});
