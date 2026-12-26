import { describe, expect, it } from "bun:test";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { renderToStaticMarkup } from "react-dom/server";
import { OrderDetailPage, VendorDeliveryPlaces } from "../src/admin/pages/OrderDetailPage";
import VendorPlacesEditor from "../src/astro/islands/VendorPlacesEditor";
import type { RuleDraft } from "../src/astro/vendor-settings";
import { REGION_TABLE } from "../src/data/regions";

const editor = (draft: RuleDraft, currencies = ["KES"]) =>
	renderToStaticMarkup(
		<VendorPlacesEditor
			ruleNumber={1}
			draft={draft}
			currencies={currencies}
			regions={REGION_TABLE}
			disabled={false}
			onChange={() => {}}
		/>,
	);
const kenya = (over: Partial<RuleDraft> = {}): RuleDraft => ({
	countries: ["KE"],
	fees: { KES: "900" },
	...over,
});

describe("the places editor", () => {
	it("lists every county, and labels each place's fee", () => {
		const html = editor(
			kenya({ places: [{ region: "30", area: "Westlands", fees: { KES: "200" } }] }),
		);
		expect(html.match(/<option value="\d/g)).toHaveLength(47);
		expect(html).toContain('aria-label="Fee for Westlands, Nairobi City in KES"');
		expect(html).toContain('aria-label="Remove Westlands, Nairobi City"');
	});

	it("says what an empty list means", () => {
		expect(editor(kenya())).toContain("One fee for the whole country.");
	});

	it("previews a pasted list, and can't add one with a wrong row", () => {
		const add = (html: string) => /<button[^>]*>Add these places/.exec(html)?.[0];
		const good = editor(kenya({ paste: "Mombasa,,0\nNairobi,Karen,300" }));
		expect(good).toContain("New: Mombasa, Free delivery (KES 0.00)");
		expect(good).toContain("New: Karen, Nairobi City, KES 300.00");
		expect(add(good)).not.toContain("disabled");
		const bad = editor(kenya({ paste: "Mombasa,,600\nNairoby,,1" }));
		expect(bad).toContain("1 of 2 rows to fix");
		expect(bad).toContain("Row 2: &quot;Nairoby&quot; is not a county in Kenya.");
		expect(add(bad)).toContain("disabled");
	});

	it("stays away from rules for several countries, or one with no named regions", () => {
		expect(editor(kenya({ countries: ["KE", "UG"] }))).toBe("");
		expect(editor(kenya({ countries: ["AQ"] }))).toBe("");
		const places = [{ region: "30", area: "", fees: { KES: "1" } }];
		expect(editor(kenya({ countries: ["KE", "UG"], places }))).toContain("one country only");
	});
});

describe("the admin order page", () => {
	it("shows the place a delivery fee was charged for, and nothing for a country fee", () => {
		expect(OrderDetailPage).toBeDefined();
		const amount = { amount: 20_000, currency: "KES" };
		const html = renderToStaticMarkup(
			<VendorDeliveryPlaces
				order={{
					vendorShipping: [
						{ vendorId: "a", vendorName: "Acme Prints", amount, place: "Westlands, Nairobi City" },
						{ vendorId: "b", vendorName: "Beta", amount },
					],
				}}
			/>,
		);
		expect(html).toContain("Westlands, Nairobi City (Acme Prints");
		expect(html).not.toContain("Beta");
	});
});

describe("the hosted checkout form", () => {
	const form = readFileSync(
		join(import.meta.dir, "../src/astro/components/HostedCheckoutForm.astro"),
		"utf8",
	);

	it("offers no elsewhere where a seller's fee needs the region", () => {
		expect(form).toContain("if (!choice.complete) regionSelect.add(");
	});

	it("stops payment when the place is edited, or the fee changes with the typed town", () => {
		expect(form).toContain('locForm.addEventListener("input", dropQuote)');
		expect(form).toContain("return !deliveryChanged(cart);");
		expect(form).toContain("if (quoted !== quote) return;");
	});

	it("keeps the old fee out of the summary until the place is quoted, whatever else reloads it", () => {
		const sidebar = readFileSync(
			join(import.meta.dir, "../src/astro/islands/CheckoutSidebarIsland.tsx"),
			"utf8",
		);
		// Only the form ends the wait: a coupon also sends `cart-updated`.
		expect(form).toMatch(/function dropQuote\(\) \{[^}]*deliveryPending\(true\);/);
		expect(form).toMatch(/deliveryPending\(false\);\s*window\.dispatchEvent\(\s*new CustomEvent\("dashcommerce:cart-updated"/);
		expect(sidebar).toContain("setDeliveryPending(awaitingQuote.current);");
		expect(sidebar).not.toContain("setDeliveryPending(false)");
	});
});
