/**
 * The embedded (Stripe Elements) checkout asks where it ships with the same
 * country, region and area choices as the hosted form, and doesn't move to
 * payment before a shipping option is chosen. Core has no DOM test setup, so
 * the wiring is checked in source; the picker itself is shared with the
 * hosted form's behaviour and exported for storefronts.
 */

import { describe, expect, it } from "bun:test";
import { readFileSync } from "node:fs";
import { join } from "node:path";

const root = join(import.meta.dir, "..", "..");
const starterCheckout = readFileSync(join(root, "starter/src/pages/checkout.astro"), "utf8");
const picker = readFileSync(join(root, "core/src/astro/location-picker.ts"), "utf8");
const corePackage = JSON.parse(readFileSync(join(root, "core/package.json"), "utf8")) as {
	exports: Record<string, unknown>;
};

/** The embedded form's markup, between its contact form and the payment step. */
const embeddedForm = starterCheckout.slice(
	starterCheckout.indexOf('<form id="contact"'),
	starterCheckout.indexOf("<!-- Step 2: Payment -->"),
);

describe("the embedded checkout's location fields", () => {
	it("offers the country as a list, not a two-letter code box", () => {
		expect(embeddedForm).toMatch(/<select required id="country"/);
		expect(embeddedForm).not.toContain(
			'ISO-2 code)</small></span>\n              <input required id="country"',
		);
	});

	it("has a region and an area picker, hidden until a zone uses them", () => {
		expect(embeddedForm).toMatch(/id="region-field" hidden/);
		expect(embeddedForm).toMatch(/<select id="regionSelect"/);
		expect(embeddedForm).toMatch(/id="area-field" hidden/);
		// Free-text region stays for countries without named regions, and is optional.
		expect(embeddedForm).toMatch(/id="region-text-field"/);
		expect(embeddedForm).not.toMatch(/<input required id="region"/);
	});

	it("mounts the shared picker and re-quotes shipping on each choice", () => {
		expect(starterCheckout).toContain('from "@dashcommerce/core/astro/location-picker"');
		expect(starterCheckout).toContain("mountLocationPicker(");
		expect(starterCheckout).toContain("cart/shipping-location");
		expect(corePackage.exports["./astro/location-picker"]).toBe("./src/astro/location-picker.ts");
	});

	it("reads the regions and areas the zones name", () => {
		expect(picker).toContain("cart/shipping-regions");
		expect(picker).toContain('"Elsewhere"');
		expect(picker).toContain('"Somewhere else"');
	});
});

describe("a returning shopper on the embedded checkout", () => {
	it("gets their saved county and area selected, not typed into the region box", () => {
		expect(starterCheckout).toContain("initialRegion: prefillRegion");
		expect(starterCheckout).toContain("initialArea: prefillArea");
		expect(starterCheckout).not.toContain('setVal("region",     s.region)');
		expect(picker).toContain("pendingRegion");
		expect(picker).toContain("pendingArea");
	});

	it("doesn't show fields marked hidden", () => {
		// .co-label sets display:flex, which beats the hidden attribute.
		expect(starterCheckout).toContain(".co-label[hidden] { display: none; }");
	});
});

describe("moving to payment on the embedded checkout", () => {
	it("needs a shipping option first when the cart has physical items", () => {
		expect(starterCheckout).toContain("async function shippingChosen()");
		expect(starterCheckout).toContain("Choose a shipping option in the order summary first.");
		const submit = starterCheckout.slice(starterCheckout.indexOf('form.addEventListener("submit"'));
		expect(submit.indexOf("shippingChosen()")).toBeGreaterThan(-1);
		expect(submit.indexOf("shippingChosen()")).toBeLessThan(submit.indexOf("cart/contact"));
	});
});

describe("the checkout layout", () => {
	it("lets the form column shrink so the summary can't overlap the fields", () => {
		expect(starterCheckout).toContain("grid-template-columns: minmax(0, 1fr) 22rem;");
		expect(starterCheckout).toMatch(/\.co-label select \{|\.co-label select,/);
	});
});
