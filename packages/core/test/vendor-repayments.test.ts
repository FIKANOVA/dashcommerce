/**
 * What a vendor owes the shop after a refund: worked out from the order, with
 * the amounts an admin records kept apart from it.
 */

import { afterEach, describe, expect, it } from "bun:test";
import type { PluginContext, RouteContext } from "emdash";
import {
	applyProviderRefundUpdate,
	recordLostDispute,
	refundOrder,
	reverseLostDispute,
} from "../src/orders/refund";
import {
	createMockPaymentProvider,
	registerPaymentProvider,
	resetPaymentProviders,
} from "../src/payment-provider";
import { adminApiRoutes } from "../src/routes/admin-api";
import type { Order, SellerSplit } from "../src/types";
import {
	type OpenRepayment,
	type VendorDebt,
	openRepayments,
	repaymentUpdate,
	vendorDebts,
} from "../src/vendors/repayments";
import { ADMIN_USER, EDITOR_USER, makeRouteContext } from "./helpers/route-harness";

afterEach(() => resetPaymentProviders());

const kes = (amount: number) => ({ amount, currency: "KES" });

function seller(vendorId: string | undefined, items: number, vendorAmount: number): SellerSplit {
	return {
		...(vendorId ? { vendorId } : {}),
		itemsSubtotal: kes(items),
		discount: kes(0),
		shipping: kes(0),
		tax: kes(0),
		platformFeePercent: 0,
		platformFee: kes(vendorId ? items - vendorAmount : 0),
		vendorAmount: kes(vendorAmount),
	};
}

/** Paid 1,000.00: v1 was paid 450, v2 270, and 200 is the shop's own line. */
function makeOrder(over: Partial<Order> = {}): Order {
	return {
		id: "ord_1",
		orderNumber: "1001",
		status: "processing",
		paymentStatus: "paid",
		currency: "KES",
		customerEmail: "shopper@example.com",
		paidTotal: kes(100_000),
		refundedTotal: kes(0),
		total: kes(100_000),
		providerId: "acme",
		paymentReference: "pay_1",
		stripePaymentIntentId: "pay_1",
		sellerSplits: [
			seller("v1", 50_000, 45_000),
			seller("v2", 30_000, 27_000),
			seller(undefined, 20_000, 0),
		],
		createdAt: "2026-01-01T00:00:00.000Z",
		updatedAt: "2026-01-01T00:00:00.000Z",
		...over,
	} as Order;
}

const partly = (amount: number, over: Partial<Order> = {}) =>
	makeOrder({
		status: "partially-refunded",
		paymentStatus: "partially-refunded",
		refundedTotal: kes(amount),
		...over,
	});
const fully = (over: Partial<Order> = {}) =>
	makeOrder({
		status: "refunded",
		paymentStatus: "refunded",
		refundedTotal: kes(100_000),
		...over,
	});

const saved = (over: Record<string, unknown> = {}) => ({
	orderId: "ord_1",
	vendorId: "v1",
	repaid: 0,
	updatedAt: "2026-01-02T00:00:00.000Z",
	...over,
});

const summary = (rows: ReturnType<typeof vendorDebts>) =>
	rows.map((d) => [
		d.vendorId,
		d.owed?.amount ?? null,
		d.repaid.amount,
		d.outstanding?.amount ?? null,
	]);

describe("what each vendor owes", () => {
	it("is nothing until something is refunded", () => {
		expect(vendorDebts(makeOrder(), [])).toEqual([]);
	});

	it("is all they were paid when the whole order is refunded", () => {
		const rows = vendorDebts(fully(), []);
		expect(summary(rows)).toEqual([
			["v1", 45_000, 0, 45_000],
			["v2", 27_000, 0, 27_000],
		]);
		expect(rows[0]?.paid).toEqual(kes(45_000));
	});

	it("is unknown for part of an order until an admin says", () => {
		expect(summary(vendorDebts(partly(50_000), []))).toEqual([
			["v1", null, 0, null],
			["v2", null, 0, null],
		]);
		expect(
			summary(vendorDebts(partly(50_000), [saved({ owed: 45_000, refundedTotal: 50_000 })])),
		).toEqual([
			["v1", 45_000, 0, 45_000],
			["v2", null, 0, null],
		]);
	});

	it("is unknown again after a second refund, and keeps what was repaid", () => {
		const said = [saved({ owed: 20_000, refundedTotal: 25_000, repaid: 5_000 })];
		expect(summary(vendorDebts(partly(25_000), said))[0]).toEqual(["v1", 20_000, 5_000, 15_000]);
		expect(summary(vendorDebts(partly(60_000), said))[0]).toEqual(["v1", null, 5_000, null]);
		// The refunds now cover the order, so the amount is known without asking.
		expect(summary(vendorDebts(fully(), said))[0]).toEqual(["v1", 45_000, 5_000, 40_000]);
	});

	it("can be less than they were paid on a full refund, when an admin says so", () => {
		const said = [saved({ owed: 0, refundedTotal: 100_000 })];
		expect(summary(vendorDebts(fully(), said))[0]).toEqual(["v1", 0, 0, 0]);
	});

	it("covers a refund made in the provider's dashboard and marked by hand", () => {
		// The status changes and the refunded total does not.
		const byHand = makeOrder({ status: "refunded" });
		expect(summary(vendorDebts(byHand, []))[0]).toEqual(["v1", 45_000, 0, 45_000]);
		const part = makeOrder({ status: "partially-refunded" });
		expect(summary(vendorDebts(part, []))[0]).toEqual(["v1", null, 0, null]);
		expect(summary(vendorDebts(part, [saved({ owed: 10_000, refundedTotal: 0 })]))[0]).toEqual([
			"v1",
			10_000,
			0,
			10_000,
		]);
	});

	it("shows money repaid for a refund that no longer counts", () => {
		expect(summary(vendorDebts(makeOrder(), [saved({ repaid: 5_000 })]))).toEqual([
			["v1", 0, 5_000, 0],
		]);
	});

	it("leaves out Stripe, a vendor who was paid nothing, and orders with no vendor", () => {
		expect(vendorDebts(fully({ providerId: "stripe" }), [])).toEqual([]);
		expect(vendorDebts(fully({ providerId: undefined }), [])).toEqual([]);
		expect(vendorDebts(fully({ sellerSplits: undefined }), [])).toEqual([]);
		expect(vendorDebts(fully({ sellerSplits: [seller("v1", 500, 0)] }), [])).toEqual([]);
	});
});

describe("recording an amount", () => {
	const update = (
		order: Order,
		input: Parameters<typeof repaymentUpdate>[2],
		rows: Parameters<typeof repaymentUpdate>[1] = [],
	) => repaymentUpdate(order, rows, input);

	it("keeps what was refunded when the amount was said", () => {
		expect(update(partly(50_000), { vendorId: "v1", owed: 40_000, repaid: 10_000 })).toMatchObject({
			repayment: {
				orderId: "ord_1",
				vendorId: "v1",
				owed: 40_000,
				refundedTotal: 50_000,
				repaid: 10_000,
			},
		});
	});

	it("does not fix the amount owed when only a repayment is recorded", () => {
		const result = update(fully(), { vendorId: "v1", repaid: 10_000 });
		expect(result).toMatchObject({ repayment: { repaid: 10_000 } });
		expect(result).not.toHaveProperty("repayment.owed");
	});

	it("leaves out what the request leaves out", () => {
		const before = [saved({ owed: 40_000, refundedTotal: 50_000, repaid: 10_000 })];
		expect(update(partly(50_000), { vendorId: "v1", repaid: 25_000 }, before)).toMatchObject({
			repayment: { owed: 40_000, refundedTotal: 50_000, repaid: 25_000 },
		});
		expect(update(partly(50_000), { vendorId: "v1", owed: 30_000 }, before)).toMatchObject({
			repayment: { owed: 30_000, repaid: 10_000 },
		});
	});

	it("keeps what vendors owe between them within what was refunded", () => {
		const other = [saved({ vendorId: "v2", owed: 15_000, refundedTotal: 40_000 })];
		expect(update(partly(40_000), { vendorId: "v1", owed: 25_000 }, other)).toMatchObject({
			repayment: { owed: 25_000 },
		});
		expect(update(partly(40_000), { vendorId: "v1", owed: 25_001 }, other)).toEqual({
			error: expect.stringContaining("between them"),
		});
		// Nobody knows how much a part refund marked by hand came to.
		const byHand = makeOrder({ status: "partially-refunded" });
		const said = [saved({ vendorId: "v2", owed: 27_000, refundedTotal: 0 })];
		expect(update(byHand, { vendorId: "v1", owed: 45_000 }, said)).toHaveProperty("repayment");
	});

	it.each([
		["a vendor not on the order", fully(), { vendorId: "v9", repaid: 1 }],
		["no vendor", fully(), { repaid: 1 }],
		["an order with nothing refunded", makeOrder(), { vendorId: "v1", owed: 1 }],
		["a repayment before the amount is known", partly(50_000), { vendorId: "v1", repaid: 1 }],
		["more than was refunded", partly(20_000), { vendorId: "v1", owed: 20_001 }],
		["more than the vendor was paid", fully(), { vendorId: "v1", owed: 45_001 }],
		["a negative amount owed", fully(), { vendorId: "v1", owed: -1 }],
		["part of a cent", fully(), { vendorId: "v1", owed: 10.5 }],
		["an amount sent as text", fully(), { vendorId: "v1", owed: "100" }],
		["a null amount", fully(), { vendorId: "v1", owed: null }],
		["more repaid than owed", fully(), { vendorId: "v1", repaid: 45_001 }],
		["a negative repayment", fully(), { vendorId: "v1", repaid: -1 }],
		["nothing to save", fully(), { vendorId: "v1" }],
	])("refuses %s", (_name, order, input) => {
		expect(update(order, input)).toEqual({ error: expect.any(String) });
	});
});

// ─── Against real refunds ───────────────────────────────────────────────────

type Harness = ReturnType<typeof makeRouteContext>;
type RouteName = keyof typeof adminApiRoutes;

function shop(
	refund: { status?: "succeeded" | "pending" | "failed"; during?: () => Promise<unknown> } = {},
) {
	let n = 0;
	registerPaymentProvider({
		...createMockPaymentProvider({ id: "acme", capabilities: { splits: true } }),
		async refund(_ctx, input) {
			await refund.during?.();
			n += 1;
			return {
				providerRefundId: `re_${n}`,
				refundRequestId: input.refundRequestId,
				status: refund.status ?? "succeeded",
				amount: input.amount,
				currency: input.currency,
				raw: {},
			} as never;
		},
	});
	const harness = makeRouteContext({
		"settings:paymentProvider": "acme",
		"settings:acmeSecretKey": "test-key",
		"settings:acmeWebhookSecret": "test-secret",
	});
	harness.getCol("orders").set("ord_1", makeOrder() as never);
	return harness;
}

const refund = (ctx: PluginContext, amount: number, key: string) =>
	refundOrder(ctx, { orderId: "ord_1", amount: kes(amount), idempotencyKey: key });
const storedOrder = (h: Harness) => h.getCol("orders").get("ord_1") as unknown as Order;

interface Body {
	vendorDebts: VendorDebt[];
	items: OpenRepayment[];
	error: { message: string };
}

async function call(
	ctx: PluginContext,
	route: string,
	opts: { method?: string; query?: string; input?: unknown; user?: unknown } = {},
) {
	const user = "user" in opts ? opts.user : ADMIN_USER;
	const routeCtx = {
		request: new Request(`http://test/${route}${opts.query ?? ""}`, {
			method: opts.method ?? "POST",
		}),
		input: opts.input,
		...(user ? { user } : {}),
	} as unknown as RouteContext;
	const handler = adminApiRoutes[route as RouteName].handler as (
		r: RouteContext,
		c: PluginContext,
	) => Promise<unknown>;
	const res = (await handler(routeCtx, ctx)) as Response;
	return { status: res.status, body: (await res.json()) as Body };
}

const save = (ctx: PluginContext, input: unknown, opts: Parameters<typeof call>[2] = {}) =>
	call(ctx, "admin/orders/vendor-repayment", { query: "?id=ord_1", input, ...opts });
const detail = (ctx: PluginContext, user: unknown = ADMIN_USER) =>
	call(ctx, "admin/orders/item", { method: "GET", query: "?id=ord_1", user });

describe("refunds and recorded amounts together", () => {
	it("follows a full refund through to repaid", async () => {
		const { ctx } = shop();
		await refund(ctx, 100_000, "r1");
		expect(summary((await detail(ctx)).body.vendorDebts)).toEqual([
			["v1", 45_000, 0, 45_000],
			["v2", 27_000, 0, 27_000],
		]);
		const res = await save(ctx, { vendorId: "v1", repaid: 45_000 });
		expect(res.status).toBe(200);
		expect(summary(res.body.vendorDebts)[0]).toEqual(["v1", 45_000, 45_000, 0]);
		expect((await openRepayments(ctx)).map((r) => r.vendorId)).toEqual(["v2"]);
	});

	it("clears the debt when the provider fails the refund, and restores it for a new one", async () => {
		const { ctx } = shop({ status: "pending" });
		await refund(ctx, 100_000, "r1");
		expect(await openRepayments(ctx)).toHaveLength(2);
		await applyProviderRefundUpdate(ctx, {
			providerId: "acme",
			providerRefundId: "re_1",
			status: "failed",
		});
		expect(await openRepayments(ctx)).toEqual([]);
		expect((await detail(ctx)).body.vendorDebts).toEqual([]);
	});

	it("records no debt for a refund refused straight away", async () => {
		const { ctx } = shop({ status: "failed" });
		await refund(ctx, 100_000, "r1");
		expect((await detail(ctx)).body.vendorDebts).toEqual([]);
	});

	it("counts a lost dispute, and stops when it is won", async () => {
		const h = shop();
		const dispute = { providerId: "acme", providerDisputeId: "d1" };
		await recordLostDispute(h.ctx, storedOrder(h), { ...dispute, amount: kes(100_000) });
		expect(await openRepayments(h.ctx)).toHaveLength(2);
		await reverseLostDispute(h.ctx, storedOrder(h), dispute);
		expect(await openRepayments(h.ctx)).toEqual([]);
	});

	it("keeps an amount saved while a refund is at the provider", async () => {
		let second = false;
		const h: Harness = shop({
			during: async () => {
				if (second) {
					const res = await save(h.ctx, { vendorId: "v1", repaid: 5_000 });
					expect(res.status).toBe(200);
				}
			},
		});
		const { ctx } = h;
		await refund(ctx, 20_000, "r1");
		await save(ctx, { vendorId: "v1", owed: 10_000 });
		second = true;
		await refund(ctx, 80_000, "r2");
		expect(storedOrder(h).refundedTotal.amount).toBe(100_000);
		expect(summary((await detail(ctx)).body.vendorDebts)[0]).toEqual(["v1", 45_000, 5_000, 40_000]);
	});

	it("never writes the order when an amount is saved", async () => {
		const h = shop();
		await refund(h.ctx, 100_000, "r1");
		const before = storedOrder(h);
		await save(h.ctx, { vendorId: "v1", owed: 40_000, repaid: 1_000 });
		expect(storedOrder(h)).toBe(before);
	});
});

describe("the routes", () => {
	it("saves for an admin only, by POST", async () => {
		const h = shop();
		await refund(h.ctx, 100_000, "r1");
		for (const user of [EDITOR_USER, undefined]) {
			expect((await save(h.ctx, { vendorId: "v1", repaid: 1 }, { user })).status).toBe(403);
			expect((await call(h.ctx, "admin/vendors/repayments", { method: "GET", user })).status).toBe(
				403,
			);
		}
		expect((await save(h.ctx, { vendorId: "v1", repaid: 1 }, { method: "GET" })).status).toBe(405);
		expect(h.getCol("vendor_repayments").size).toBe(0);
	});

	it("answers 404 for no such order and 400 with the reason for a bad amount", async () => {
		const { ctx } = shop();
		await refund(ctx, 100_000, "r1");
		expect((await save(ctx, { vendorId: "v1", repaid: 1 }, { query: "?id=nope" })).status).toBe(
			404,
		);
		const bad = await save(ctx, { vendorId: "v1", repaid: 99_999 });
		expect(bad.status).toBe(400);
		expect(bad.body.error.message).toContain("repaid");
		expect((await save(ctx, undefined)).status).toBe(400);
	});

	it("lists open debts newest first, with names, across every kind of refund", async () => {
		const h = shop();
		const orders = h.getCol("orders");
		orders.clear();
		const put = (id: string, order: Order) =>
			orders.set(id, {
				...order,
				id,
				orderNumber: id,
				paymentReference: id,
				stripePaymentIntentId: id,
				sellerSplits: [seller("v1", 50_000, 45_000)],
			} as never);
		put("full", fully({ createdAt: "2026-01-01T00:00:00.000Z" }));
		put("part", partly(10_000, { createdAt: "2026-01-04T00:00:00.000Z" }));
		put("hand", makeOrder({ status: "refunded", createdAt: "2026-01-02T00:00:00.000Z" }));
		put("shipped", partly(10_000, { status: "completed", createdAt: "2026-01-03T00:00:00.000Z" }));
		put("stripe", fully({ providerId: "stripe" }));
		put("paid", makeOrder());
		h.getCol("vendors").set("v1", { name: "Print Works" });
		const res = await call(h.ctx, "admin/vendors/repayments", { method: "GET" });
		expect(res.status).toBe(200);
		expect(res.body.items.map((r) => r.orderId)).toEqual(["part", "shipped", "hand", "full"]);
		expect(res.body.items[0]).toMatchObject({
			orderNumber: "part",
			vendorId: "v1",
			vendorName: "Print Works",
			owed: null,
			outstanding: null,
		});
	});

	it("shows an editor the debts on the order page", async () => {
		const { ctx } = shop();
		await refund(ctx, 100_000, "r1");
		expect((await detail(ctx, EDITOR_USER)).body.vendorDebts).toHaveLength(2);
	});
});
