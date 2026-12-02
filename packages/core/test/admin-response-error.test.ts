/**
 * Failed admin requests show the server's reason, not "Request failed with 409".
 */

import { describe, expect, it } from "bun:test";
import { responseErrorMessage } from "../src/admin/response-error";

const fallback = "Request failed with 409";
const json = (body: unknown, status = 409) =>
	new Response(JSON.stringify(body), { status, headers: { "Content-Type": "application/json" } });

describe("admin request error message", () => {
	it("shows a DashCommerce route's error text", async () => {
		const res = json({
			error:
				"Paystack refused to resume this subscription: Subscription has been cancelled, and cannot be reactivated",
			code: "subscription_action_refused",
		});
		expect(await responseErrorMessage(res, fallback)).toBe(
			"Paystack refused to resume this subscription: Subscription has been cancelled, and cannot be reactivated",
		);
	});

	it("shows an EmDash route's error message", async () => {
		const res = json({ error: { code: "FORBIDDEN", message: "Insufficient permissions" } }, 403);
		expect(await responseErrorMessage(res, fallback)).toBe("Insufficient permissions");
	});

	it("falls back when the body isn't JSON or has no message", async () => {
		expect(await responseErrorMessage(new Response("Bad Gateway", { status: 502 }), fallback)).toBe(fallback);
		expect(await responseErrorMessage(json({ ok: false }), fallback)).toBe(fallback);
	});
});
