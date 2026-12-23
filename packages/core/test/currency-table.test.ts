import { describe, expect, test } from "bun:test";
import { CURRENCY_TABLE, normalizeCurrencyList } from "../src/data/currencies";
import { minorUnitsFactor } from "../src/money";

describe("currency table", () => {
	test("accepts the East African currencies a shop can enable", () => {
		expect(normalizeCurrencyList(["UGX", "ETB"])).toEqual(["UGX", "ETB"]);
	});

	test("UGX and ETB decimals agree with the money helpers", () => {
		for (const code of ["UGX", "ETB"]) {
			const info = CURRENCY_TABLE.find((c) => c.code === code);
			expect(10 ** (info?.decimals ?? -1)).toBe(minorUnitsFactor(code));
		}
	});
});
