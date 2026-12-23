/** Checking and tidying the vendor prices saved on a product or variant. */

import type { PriceMap, VendorPriceMap } from "../types";

/** Why vendor prices cannot be saved beside `prices`, or null. */
export function vendorPriceProblem(vendorPrices: unknown, prices: PriceMap): string | null {
	if (vendorPrices === undefined || vendorPrices === null) return null;
	if (typeof vendorPrices !== "object" || Array.isArray(vendorPrices)) {
		return "Vendor prices must be an object keyed by currency.";
	}
	for (const [code, entry] of Object.entries(vendorPrices as Record<string, unknown>)) {
		const amount = (entry as { amount?: unknown } | null)?.amount;
		if (!Number.isSafeInteger(amount)) {
			return `The vendor price in ${code} must be a whole number of minor units.`;
		}
		if ((amount as number) <= 0) return `The vendor price in ${code} must be more than 0.`;
		const price = prices[code.toUpperCase()]?.amount;
		if (price !== undefined && (amount as number) > price) {
			return `The vendor price in ${code} is more than the price it sells for.`;
		}
	}
	return null;
}

/** `raw` with upper-case currency codes and nothing but the amounts. Check it first. */
export function cleanVendorPrices(raw: unknown): VendorPriceMap | undefined {
	const entries = Object.entries((raw ?? {}) as VendorPriceMap);
	if (entries.length === 0) return undefined;
	return Object.fromEntries(
		entries.map(([code, entry]) => [code.toUpperCase(), { amount: entry.amount }]),
	);
}
