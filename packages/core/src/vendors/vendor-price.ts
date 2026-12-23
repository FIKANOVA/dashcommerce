/**
 * Vendor prices: the exact amount a vendor is paid for one unit, set per
 * currency on a product or a variant. The shop keeps the rest of what the
 * shopper pays for the item. A line without one pays the vendor a percentage.
 *
 * They are read here from the stored product, never from the cart, because
 * the cart is sent to the shopper.
 */

import type { PluginContext } from "emdash";
import type { CurrencyCode } from "../money";
import { normalizeProductFields } from "../products/normalize";
import { getVariant } from "../products/variants";
import type { CartLineItem } from "../types";

/**
 * A coupon that takes too much of the shop's part of a line with a vendor
 * price. The message is shown to the shopper.
 */
export class VendorCouponError extends Error {
	constructor() {
		super("This coupon takes too much off the items in your cart. Remove it, or try another.");
		this.name = "VendorCouponError";
	}
}

/** The vendor price of each vendor-owned line that has one, per unit, by line id. */
export async function loadVendorPrices(
	ctx: PluginContext,
	items: readonly CartLineItem[],
	currency: CurrencyCode,
): Promise<Map<string, number>> {
	const prices = new Map<string, number>();
	if (!ctx.content) return prices;
	for (const item of items) {
		if (!item.vendorId) continue;
		const record = await ctx.content.get("products", item.productId);
		if (!record) continue;
		const variant = item.variantId ? await getVariant(ctx, item.variantId) : null;
		const price =
			variant?.vendorPrices?.[currency] ??
			normalizeProductFields(record.data as Record<string, unknown>).vendorPrices?.[currency];
		if (!price) continue;
		if (!Number.isSafeInteger(price.amount) || price.amount <= 0) {
			throw new Error(`${item.title} has an invalid vendor price in ${currency}`);
		}
		prices.set(item.lineId, price.amount);
	}
	return prices;
}
