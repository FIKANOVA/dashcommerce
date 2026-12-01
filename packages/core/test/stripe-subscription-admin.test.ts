/**
 * Stripe subscriptions as the admin sees them.
 *
 * - Current Stripe API versions put the billing period on the subscription
 *   item, not the subscription, so the stored period must come from there.
 * - Stripe keeps a subscription "active" while its collection is paused,
 *   so a set `pause_collection` must show as paused, both from the webhook
 *   and straight after the admin's own Pause (and Resume must clear it).
 * - A cancel-at-period-end can be undone with "keep", for providers that
 *   can do it.
 */

import { afterEach, describe, expect, it } from "bun:test";
import type { PluginContext, RouteContext } from "emdash";
import {
	createMockPaymentProvider,
	registerPaymentProvider,
	resetPaymentProviders,
} from "../src/payment-provider";
import { adminApiRoutes } from "../src/routes/admin-api";
import type { Subscription } from "../src/types";
import { ADMIN_USER, deliverWebhook, makeRouteContext } from "./helpers/route-harness";

afterEach(() => resetPaymentProviders());

const whsec = "whsec_test_admin_subs";
const PERIOD_START = 1_764_547_200; // 1 Dec 2025
const PERIOD_END = 1_767_225_600; // 1 Jan 2026

async function stripeSignature(payload: string): Promise<string> {
	const t = Math.floor(Date.now() / 1000);
	const enc = new TextEncoder();
	const key = await crypto.subtle.importKey(
		"raw",
		enc.encode(whsec),
		{ name: "HMAC", hash: "SHA-256" },
		false,
		["sign"],
	);
	const mac = new Uint8Array(await crypto.subtle.sign("HMAC", key, enc.encode(`${t}.${payload}`)));
	return `t=${t},v1=${Array.from(mac, (b) => b.toString(16).padStart(2, "0")).join("")}`;
}

/** A subscription as Stripe API version 2026-10-28 sends it: the period lives on the item. */
function stripeSub(overrides: Record<string, unknown> = {}) {
	return {
		id: "sub_admin_plan",
		object: "subscription",
		customer: "cus_admin",
		status: "active",
		cancel_at_period_end: false,
		pause_collection: null,
		metadata: { dashcommerceProductId: "prod_plan" },
		items: {
			data: [
				{
					id: "si_admin",
					quantity: 1,
					current_period_start: PERIOD_START,
					current_period_end: PERIOD_END,
					price: {
						id: "price_admin",
						currency: "kes",
						unit_amount: 50000,
						recurring: { interval: "month", interval_count: 1 },
					},
				},
			],
		},
		...overrides,
	};
}

interface StripeCall {
	method: string;
	url: string;
	body: URLSearchParams;
}

/** A Stripe shop whose API answers subscription updates with `reply`. */
function stripeShop(reply: () => Record<string, unknown>) {
	const calls: StripeCall[] = [];
	const h = makeRouteContext(
		{
			"settings:paymentProvider": "stripe",
			"settings:stripeSecretKey": "sk_test_admin_subs",
			"settings:stripeWebhookSecret": whsec,
			"settings:storeCurrency": "KES",
			"settings:currencies": ["KES"],
		},
		async (url, init) => {
			const body = new URLSearchParams(typeof init?.body === "string" ? init.body : "");
			calls.push({ method: init?.method ?? "GET", url, body });
			if (url.includes("/v1/subscriptions/sub_admin_plan") && init?.method === "POST") {
				return new Response(JSON.stringify(reply()), {
					status: 200,
					headers: { "Content-Type": "application/json" },
				});
			}
			throw new Error(`Unexpected request: ${init?.method} ${url}`);
		},
	);
	return { ...h, calls };
}

async function sendSubscriptionEvent(ctx: PluginContext, id: string, object: unknown) {
	const payload = JSON.stringify({ id, type: "customer.subscription.updated", data: { object } });
	const res = await deliverWebhook(ctx, payload, {
		"stripe-signature": await stripeSignature(payload),
	});
	expect(res.status).toBe(200);
}

function storedSub(getCol: (name: string) => Map<string, Record<string, unknown>>) {
	const rows = [...getCol("subscriptions").entries()];
	expect(rows).toHaveLength(1);
	const [id, data] = rows[0] as [string, Record<string, unknown>];
	return { ...(data as unknown as Subscription), id };
}

async function adminCall(
	ctx: PluginContext,
	route: "admin/subscriptions/action" | "admin/subscriptions",
	query: string,
	input?: Record<string, unknown>,
) {
	const routeCtx = {
		request: new Request(`http://test/${route}${query}`, {
			method: route === "admin/subscriptions" ? "GET" : "POST",
		}),
		input,
		user: ADMIN_USER,
	} as unknown as RouteContext;
	const handler = adminApiRoutes[route].handler as (
		r: RouteContext,
		c: PluginContext,
	) => Promise<unknown>;
	const res = (await handler(routeCtx, ctx)) as Response;
	return { status: res.status, body: (await res.json()) as Record<string, unknown> };
}

describe("the billing period of a Stripe subscription", () => {
	it("comes from the subscription item on current API versions", async () => {
		const { ctx, getCol } = stripeShop(() => stripeSub());
		await sendSubscriptionEvent(ctx, "evt_period", stripeSub());

		const sub = storedSub(getCol);
		// Before the fix both fell back to "now", so the admin showed
		// "1/12 → 1/12" and the cancel dialog the wrong end date.
		expect(sub.currentPeriodStart).toBe(new Date(PERIOD_START * 1000).toISOString());
		expect(sub.currentPeriodEnd).toBe(new Date(PERIOD_END * 1000).toISOString());
	});

	it("still reads the subscription's own fields on older API versions", async () => {
		const { ctx, getCol } = stripeShop(() => stripeSub());
		const { current_period_start: _start, current_period_end: _end, ...legacyItem } =
			stripeSub().items.data[0] as Record<string, unknown>;
		const legacy = stripeSub({
			current_period_start: PERIOD_START,
			current_period_end: PERIOD_END,
			items: { data: [legacyItem] },
		});
		await sendSubscriptionEvent(ctx, "evt_period_legacy", legacy);

		expect(storedSub(getCol).currentPeriodEnd).toBe(new Date(PERIOD_END * 1000).toISOString());
	});
});

describe("pausing a Stripe subscription", () => {
	it("shows a subscription with pause_collection set as paused", async () => {
		const { ctx, getCol } = stripeShop(() => stripeSub());
		await sendSubscriptionEvent(
			ctx,
			"evt_paused",
			stripeSub({ pause_collection: { behavior: "mark_uncollectible" } }),
		);

		expect(storedSub(getCol).status).toBe("paused");
	});

	it("marks the row paused as soon as the admin pauses it, and resume clears it", async () => {
		let paused = true;
		const { ctx, getCol, calls } = stripeShop(() =>
			stripeSub(paused ? { pause_collection: { behavior: "mark_uncollectible" } } : {}),
		);
		await sendSubscriptionEvent(ctx, "evt_created", stripeSub());
		const { id } = storedSub(getCol);

		const pausedRes = await adminCall(
			ctx,
			"admin/subscriptions/action",
			`?id=${id}&action=pause`,
			{},
		);
		expect(pausedRes.status).toBe(200);
		expect(calls.at(-1)?.body.get("pause_collection[behavior]")).toBe("mark_uncollectible");
		// No webhook yet: the row must already say paused so Resume shows.
		expect(storedSub(getCol).status).toBe("paused");

		paused = false;
		const resumed = await adminCall(ctx, "admin/subscriptions/action", `?id=${id}&action=resume`, {});
		expect(resumed.status).toBe(200);
		expect(calls.at(-1)?.body.get("pause_collection")).toBe("");
		expect(storedSub(getCol).status).toBe("active");
	});
});

describe("keeping a subscription that cancels at period end", () => {
	it("unsets cancel_at_period_end at Stripe and on the local row", async () => {
		const { ctx, getCol, calls } = stripeShop(() => stripeSub({ cancel_at_period_end: false }));
		await sendSubscriptionEvent(ctx, "evt_cancelling", stripeSub({ cancel_at_period_end: true }));
		const { id } = storedSub(getCol);
		expect(storedSub(getCol).cancelAtPeriodEnd).toBe(true);

		const list = await adminCall(ctx, "admin/subscriptions", "");
		expect((list.body.items as Array<{ canKeep?: boolean }>)[0]?.canKeep).toBe(true);

		const res = await adminCall(ctx, "admin/subscriptions/action", `?id=${id}&action=keep`, {});
		expect(res.status).toBe(200);
		expect(calls).toHaveLength(1);
		expect(calls[0]?.method).toBe("POST");
		expect(calls[0]?.url).toContain("/v1/subscriptions/sub_admin_plan");
		expect(calls[0]?.body.get("cancel_at_period_end")).toBe("false");
		expect(storedSub(getCol).cancelAtPeriodEnd).toBe(false);
	});

	it("is not offered, and is refused, for a provider that cannot do it", async () => {
		registerPaymentProvider(createMockPaymentProvider({ id: "acme" }));
		const { ctx, getCol } = makeRouteContext({ "settings:acmeSecretKey": "test-key" });
		const now = new Date().toISOString();
		await ctx.storage.subscriptions.put("sub_local", {
			id: "sub_local",
			stripeSubscriptionId: "acme:plan_1",
			providerId: "acme",
			providerSubscriptionId: "plan_1",
			customerId: "cust_1",
			productId: "prod_plan",
			status: "active",
			currency: "KES",
			unitAmount: { amount: 50000, currency: "KES" },
			quantity: 1,
			interval: "month",
			intervalCount: 1,
			currentPeriodStart: now,
			currentPeriodEnd: now,
			cancelAtPeriodEnd: true,
			createdAt: now,
			updatedAt: now,
		} satisfies Subscription);

		const list = await adminCall(ctx, "admin/subscriptions", "");
		expect((list.body.items as Array<{ canKeep?: boolean }>)[0]?.canKeep).toBe(false);

		const res = await adminCall(ctx, "admin/subscriptions/action", "?id=sub_local&action=keep", {});
		expect(res.status).toBe(409);
		expect(storedSub(getCol).cancelAtPeriodEnd).toBe(true);
	});
});
