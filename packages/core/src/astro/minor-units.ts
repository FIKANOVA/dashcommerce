/**
 * How many minor units one unit of a currency holds.
 *
 * shortcut: a copy of the sets and `minorUnitsFactor` in `src/money.ts`,
 * because `src/astro` ships as source and cannot import outside itself
 * (`bun run pack:check`). test/vendor-settings-ui.test.ts fails when the two
 * differ. Upgrade by moving the sets here and importing them in
 * `src/money.ts`, the way the server already imports `tax-rows.ts`.
 */

export const ZERO_DECIMAL_CURRENCIES: ReadonlySet<string> = new Set([
	"BIF",
	"CLP",
	"DJF",
	"GNF",
	"ISK",
	"JPY",
	"KMF",
	"KRW",
	"MGA",
	"PYG",
	"RWF",
	"UGX",
	"VND",
	"VUV",
	"XAF",
	"XOF",
	"XPF",
]);

export const THREE_DECIMAL_CURRENCIES: ReadonlySet<string> = new Set([
	"BHD",
	"IQD",
	"JOD",
	"KWD",
	"LYD",
	"OMR",
	"TND",
]);

export function minorUnitsFactor(currency: string): number {
	const code = currency.toUpperCase();
	if (ZERO_DECIMAL_CURRENCIES.has(code)) return 1;
	if (THREE_DECIMAL_CURRENCIES.has(code)) return 1000;
	return 100;
}

/** How many decimals the currency is written with. */
export function decimalsOf(currency: string): number {
	return String(minorUnitsFactor(currency)).length - 1;
}

/** Minor units as the text of a fee input: 500 USD is "5.00", 500 JPY is "500". */
export function minorToInput(minor: number, currency: string): string {
	return (minor / minorUnitsFactor(currency)).toFixed(decimalsOf(currency));
}

/**
 * The text of a fee input as minor units, or null when it is not a plain
 * amount of 0 or more with no more decimals than the currency has. Read
 * digit by digit, so no amount is rounded.
 */
export function inputToMinor(input: string, currency: string): number | null {
	const match = /^(\d+)(?:\.(\d*))?$/.exec(input.trim());
	if (!match) return null;
	const decimals = decimalsOf(currency);
	const fraction = match[2] ?? "";
	if (fraction.length > decimals) return null;
	const minor = Number(`${match[1]}${fraction.padEnd(decimals, "0")}`);
	return Number.isSafeInteger(minor) ? minor : null;
}
