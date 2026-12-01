/**
 * Subscription settings written in snake_case (the demo catalogue, hand-written
 * JSON) must reach checkout with the same meaning as camelCase. A dropped
 * `interval_count` made Paystack refuse the plan ("every undefined months").
 */

import { describe, expect, it } from "bun:test";
import { normalizeProductFields } from "../src/products/normalize";

describe("subscription_config keys", () => {
	it("reads interval_count and trial_days written in snake_case", () => {
		const fields = normalizeProductFields({
			title: "Monthly Box",
			type: "subscription",
			subscription_config: { interval: "month", interval_count: 1, trial_days: 7 },
		});
		expect(fields.subscriptionConfig).toEqual({ interval: "month", intervalCount: 1, trialDays: 7 });
	});

	it("reads the same keys from a JSON string", () => {
		const fields = normalizeProductFields({
			title: "Quarterly Box",
			type: "subscription",
			subscription_config: '{"interval":"month","interval_count":3}',
		});
		expect(fields.subscriptionConfig).toEqual({ interval: "month", intervalCount: 3 });
	});

	it("keeps camelCase settings as they are", () => {
		const fields = normalizeProductFields({
			title: "Weekly Box",
			type: "subscription",
			subscription_config: { interval: "week", intervalCount: 2, stripePriceId: "price_1" },
		});
		expect(fields.subscriptionConfig).toEqual({
			interval: "week",
			intervalCount: 2,
			stripePriceId: "price_1",
		});
	});
});
