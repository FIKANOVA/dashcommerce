/** Reading a price cell, and working out the shop price and the vendor's pay. */
import { describe, expect, it } from "bun:test";
import { readPrice, workOutPrices } from "../src/import/prices";

describe("readPrice", () => {
	const read = (cell: string, currency = "KES") => readPrice(cell, currency);

	it("reads plain numbers, commas and the currency code, in minor units", () => {
		for (const cell of ["2400", "2,400", "2400.00", "KES 2,400", "kes2400", "2,400 KES", " 2400 "]) {
			expect(read(cell)).toBe(240_000);
		}
		expect(read("1,234,567")).toBe(123_456_700);
		expect(read("19.99", "USD")).toBe(1999);
		expect(read("$19.5", "USD")).toBe(1950);
		expect(read("2400", "UGX")).toBe(2400);
		expect(read("0")).toBe(0);
	});

	it("refuses what it would have to guess at", () => {
		for (const cell of [
			"1.2k", "-50", "1.2.3", "12OO", "ten", "", "USD 20", "10-20", "1e3", "50%", "#N/A",
			"1,2", "12,34", "1,23,456", // a comma that is not a thousands comma
			"1.200", // 1.2 or 1,200, depending on the country
			"99999999999999999",
		]) {
			expect(read(cell)).toBeNull();
		}
	});

	it("rounds a longer decimal, as a formula leaves one", () => {
		expect(read("833.333333333333")).toBe(83_333);
		expect(read("1.250", "KWD")).toBe(1250);
	});
});

describe("workOutPrices", () => {
	const rule = { currency: "KES", markupPercent: 20, minMarkup: 10_000, feePercent: 2.5 };
	const work = (list: number, shop?: number) =>
		workOutPrices({ listPrice: list * 100, shopPrice: shop === undefined ? undefined : shop * 100 }, rule);

	it("adds the percentage, or the smallest markup when that is more", () => {
		expect(work(2000)).toEqual({ shopPrice: 240_000, vendorPrice: 194_000 });
		expect(work(300)).toEqual({ shopPrice: 40_000, vendorPrice: 29_000 });
		expect(work(500)).toEqual({ shopPrice: 60_000, vendorPrice: 48_500 });
	});

	it("uses the sheet's shop price instead, exactly as typed", () => {
		expect(work(300, 900)).toEqual({ shopPrice: 90_000, vendorPrice: 27_800 });
		expect(work(300, 900.5).shopPrice).toBe(90_050);
	});

	it("rounds to the nearest whole unit, and a half up", () => {
		// 333 × 1.2 = 399.6; 333 + 100 = 433, so 433. Its fee is 10.825, so 322.175.
		expect(work(333)).toEqual({ shopPrice: 43_300, vendorPrice: 32_200 });
		// 1,111 × 1.2 = 1,333.2 → 1,333. 1,111 − 33.325 = 1,077.675 → 1,078.
		expect(work(1111)).toEqual({ shopPrice: 133_300, vendorPrice: 107_800 });
		const half = { currency: "KES", markupPercent: 0, minMarkup: 0, feePercent: 5 };
		// 5% of 10 is 0.5: 9.5 rounds up to 10.
		expect(workOutPrices({ listPrice: 1000 }, half).vendorPrice).toBe(1000);
		const exact = { currency: "KES", markupPercent: 1.1, minMarkup: 0, feePercent: 0 };
		// 500 × 1.011 = 505.5 exactly, which floating point puts just below.
		expect(workOutPrices({ listPrice: 50_000 }, exact).shopPrice).toBe(50_600);
	});

	it("works in currencies without two decimals", () => {
		const ugx = { currency: "UGX", markupPercent: 10, minMarkup: 0, feePercent: 1 };
		expect(workOutPrices({ listPrice: 5005 }, ugx)).toEqual({ shopPrice: 5506, vendorPrice: 4950 });
	});

	it("gives no vendor price when there is no list price", () => {
		expect(workOutPrices({ shopPrice: 5000 }, rule)).toEqual({ shopPrice: 5000 });
	});
});
