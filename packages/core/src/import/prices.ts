/** Read a price cell, and work out the shop price and what the vendor is paid. */

import { getCurrencyInfo } from "../data/currencies";
import { type CurrencyCode, minorUnitsFactor } from "../money";

export interface PriceRule {
	currency: CurrencyCode;
	markupPercent: number;
	/** Smallest markup, in minor units. */
	minMarkup: number;
	/** Payment fee taken off the vendor's pay, as a percentage of the shop price. */
	feePercent: number;
}

export interface WorkedPrices {
	/** Minor units. */
	shopPrice: number;
	/** Minor units. Missing without a list price. Can be 0 or less; the caller refuses that. */
	vendorPrice?: number;
}

const PLAIN = /^\d+(\.\d+)?$/;
const THOUSANDS = /^\d{1,3}(,\d{3})+(\.\d+)?$/;
/** "1.200" is 1.2 in some countries and 1,200 in others. */
const AMBIGUOUS = /^\d{1,3}\.\d{3}$/;

/** A price in minor units, or null when the cell is not plainly one price. */
export function readPrice(cell: string, currency: CurrencyCode): number | null {
	const code = currency.toUpperCase();
	let text = cell.trim();
	for (const mark of [code, getCurrencyInfo(code)?.symbol]) {
		if (!mark) continue;
		const upper = text.toUpperCase();
		if (upper.startsWith(mark.toUpperCase())) text = text.slice(mark.length).trim();
		else if (upper.endsWith(mark.toUpperCase())) text = text.slice(0, -mark.length).trim();
	}
	if (!PLAIN.test(text) && !THOUSANDS.test(text)) return null;
	const factor = minorUnitsFactor(code);
	if (factor !== 1000 && AMBIGUOUS.test(text)) return null;
	const amount = Math.round(Number(text.replaceAll(",", "")) * factor);
	return Number.isSafeInteger(amount) && amount <= 1e14 ? amount : null;
}

/** Percentages are kept to 4 decimals, so 100% is this many parts. */
const PARTS = 1_000_000;
const parts = (percent: number) => BigInt(Math.round((percent * PARTS) / 100));

/**
 * The shop price and the vendor's pay (docs: "Import products" in the README).
 * Worked-out amounts are rounded to the nearest whole unit, a half up. A shop
 * price from the sheet is kept as typed. BigInt keeps every step exact.
 */
export function workOutPrices(
	from: { listPrice?: number; shopPrice?: number },
	rule: PriceRule,
): WorkedPrices {
	const factor = minorUnitsFactor(rule.currency);
	const unit = BigInt(PARTS) * BigInt(factor);
	/** Round `amount` (minor units × PARTS) to whole units, back in minor units. */
	const round = (amount: bigint) => {
		const doubled = 2n * amount + unit;
		const floor = doubled / (2n * unit) - (doubled < 0n && doubled % (2n * unit) !== 0n ? 1n : 0n);
		return Number(floor) * factor;
	};
	const { listPrice } = from;
	if (listPrice === undefined) return { shopPrice: from.shopPrice ?? 0 };
	const list = BigInt(listPrice) * BigInt(PARTS);
	const shopPrice =
		from.shopPrice ??
		Math.max(
			round(BigInt(listPrice) * (BigInt(PARTS) + parts(rule.markupPercent))),
			round(list + BigInt(rule.minMarkup) * BigInt(PARTS)),
		);
	return { shopPrice, vendorPrice: round(list - parts(rule.feePercent) * BigInt(shopPrice)) };
}
