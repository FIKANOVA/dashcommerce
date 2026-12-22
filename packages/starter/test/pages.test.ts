/** The shop's own pages: menu links reach a seeded page, and 0 reads as free. */

import { describe, expect, test } from "bun:test";
import seed from "../.emdash/seed.json";
import { formatPrice } from "../src/lib/price";
import { richTextBlocks } from "../src/lib/rich-text";

const ROUTES = ["shop", "blog", "account", "cart", "category", "tag", "subscriptions"];

describe("menu links", () => {
	test("single-segment links go to a route or a seeded page", () => {
		const pages = seed.content.pages.map((p) => p.slug);
		const urls = JSON.stringify(seed.menus).matchAll(/"url":"\/([a-z-]+)/g);
		for (const [, first] of urls) expect([...ROUTES, ...pages]).toContain(first);
	});

	test("no page hides behind a route", () => {
		for (const page of seed.content.pages) expect(ROUTES).not.toContain(page.slug);
	});
});

test("a price of 0 reads as free, a missing one as nothing", () => {
	const prices = { KES: { amount: 0 }, USD: { amount: 500 } };
	expect(formatPrice(prices, "KES")).toBe("Free");
	expect(formatPrice(prices, "KES", "Bure")).toBe("Bure");
	expect(formatPrice(prices, "USD")).toBe("$5.00");
	expect(formatPrice(prices, "EUR")).toBeNull();
});

test("rich text comes back as blocks however it was saved", () => {
	const blocks = [{ _type: "block", _key: "a" }];
	expect(richTextBlocks(blocks)).toEqual(blocks as never);
	expect(richTextBlocks(JSON.stringify(blocks))).toEqual(blocks as never);
	for (const raw of [null, "", "plain", "[broken"]) expect(richTextBlocks(raw)).toEqual([]);
});
