/**
 * Admin → Shipping warns when a country is only partly covered by zones,
 * and when two of a zone's methods share a name.
 */

import { describe, expect, it } from "bun:test";
import { renderToStaticMarkup } from "react-dom/server";
import { CoverageWarnings, DuplicateMethodWarnings } from "../src/admin/pages/ShippingPage";
import { duplicateMethodNames, partlyCoveredCountries } from "../src/admin/shipping-warnings";
import type { ShippingMethod, ShippingZone, ShippingZoneLocation } from "../src/types";

const at = "2026-11-30T00:00:00.000Z";
function zone(id: string, locations: ShippingZoneLocation[]): ShippingZone {
	return { id, name: id, locations, order: 0, createdAt: at, updatedAt: at };
}
function method(id: string, title: string, enabled = true): ShippingMethod {
	return {
		id,
		zoneId: "z",
		type: "flat_rate",
		title,
		enabled,
		order: 0,
		config: { type: "flat_rate", amount: { amount: 20000, currency: "KES" } },
	};
}

const nairobiOnly = zone("kenya", [
	{ country: "KE", regions: ["30"] },
	{ country: "KE", areas: ["Westlands", "Kilimani"] },
]);

describe("partly covered countries", () => {
	it("flags a country named only in zones limited by county, area or postcode", () => {
		expect(partlyCoveredCountries([nairobiOnly])).toEqual(["KE"]);
		expect(partlyCoveredCountries([zone("pt", [{ country: "PT", postcodes: ["1000-1999"] }])])).toEqual([
			"PT",
		]);
	});

	it("doesn't flag it once a country-wide zone or an everywhere zone covers the rest", () => {
		expect(partlyCoveredCountries([nairobiOnly, zone("rest", [{ country: "KE" }])])).toEqual([]);
		expect(partlyCoveredCountries([nairobiOnly, zone("anywhere", [])])).toEqual([]);
		expect(partlyCoveredCountries([zone("ke", [{ country: "KE", regions: [] }])])).toEqual([]);
	});

	it("shows the warning with the country's name and an Add a country-wide zone button", () => {
		const html = renderToStaticMarkup(
			<CoverageWarnings zones={[nairobiOnly]} onAddCountryZone={() => {}} />,
		);
		expect(html).toContain("Shoppers elsewhere in Kenya see no shipping options.");
		expect(html).toContain("Add a country-wide zone");
		expect(
			renderToStaticMarkup(
				<CoverageWarnings zones={[zone("ke", [{ country: "KE" }])]} onAddCountryZone={() => {}} />,
			),
		).toBe("");
	});
});

describe("duplicate method names in a zone", () => {
	it("flags two enabled methods with the same name, ignoring case and spaces", () => {
		expect(
			duplicateMethodNames([
				method("a", "Standard shipping"),
				method("b", " standard Shipping "),
				method("c", "Express"),
			]),
		).toEqual(["Standard shipping"]);
	});

	it("doesn't flag distinct names or a disabled twin", () => {
		expect(duplicateMethodNames([method("a", "Standard"), method("b", "Express")])).toEqual([]);
		expect(duplicateMethodNames([method("a", "Standard"), method("b", "Standard", false)])).toEqual([]);
	});

	it("shows the warning naming the method", () => {
		const html = renderToStaticMarkup(
			<DuplicateMethodWarnings methods={[method("a", "Standard shipping"), method("b", "Standard shipping")]} />,
		);
		expect(html).toContain(
			"Two methods in this zone are called &#x27;Standard shipping&#x27;; shoppers can&#x27;t tell them apart.",
		);
		expect(renderToStaticMarkup(<DuplicateMethodWarnings methods={[method("a", "Standard")]} />)).toBe("");
	});
});
