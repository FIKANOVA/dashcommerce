/**
 * How one payment is divided between the platform and the vendors.
 *
 * This is the only place the sum is done, for every payment provider. On a
 * vendor's lines the platform keeps its fee, charged on the discounted item
 * price, and nothing else: the vendor is paid their items less their part of
 * the discounts, plus their shipping and their tax, less the fee. The
 * platform's own lines carry no fee and no payout.
 *
 * A line with a vendor price (`vendor-price.ts`) pays the vendor that instead.
 * The platform keeps what is left of the line, so a coupon there comes out of
 * the platform's part.
 */

import type { PluginContext } from "emdash";
import { divide, money, percent as pct } from "../money";
import type { CartState, SellerSplit } from "../types";
import { getVendor } from "./onboarding";
import { loadVendorPrices, VendorCouponError } from "./vendor-price";

// Lives in money.ts so the Lite plugin can share coupon code without bundling vendor code.
export { divide };

interface SellerPart {
	vendorId: string | undefined;
	items: number;
	discount: number;
	shipping: number;
	tax: number;
	/** Discounted total of the lines paid by percentage. Unset when there are none. */
	byPercent?: number;
	/** What the lines with a vendor price pay the vendor. Unset when there are none. */
	vendorPriceTotal?: number;
	/** What the platform keeps of those lines. */
	margin: number;
}

/**
 * What each seller is charged for, before the vendors' own records are read.
 *
 * Throws `VendorCouponError` when a coupon leaves the platform less than the
 * payment fee (`settings:paymentFeePercent`, 0 when unset) on lines with a
 * vendor price, and an ordinary error when an amount cannot be worked out.
 */
export async function sellerParts(ctx: PluginContext, cart: CartState): Promise<SellerPart[]> {
	const currency = cart.currency.trim().toUpperCase();
	let subtotal = 0;
	for (const item of cart.items) {
		if (item.lineSubtotal.currency.toUpperCase() !== currency) {
			throw new Error(`Cart line ${item.lineId} is not in ${currency}`);
		}
		if (!Number.isSafeInteger(item.lineSubtotal.amount) || item.lineSubtotal.amount < 0) {
			throw new Error(`Cart line ${item.lineId} has an invalid subtotal`);
		}
		subtotal += item.lineSubtotal.amount;
	}
	if (!Number.isSafeInteger(subtotal)) {
		throw new Error("Cart subtotal exceeds the safe integer range");
	}
	if (cart.discountTotal.amount > subtotal) {
		throw new Error("The cart's discounts are larger than its items");
	}

	const sellerOf = new Map(cart.items.map((item) => [item.lineId, item.vendorId || undefined]));
	const lineDiscounts = new Map<string, number>();
	for (const coupon of cart.coupons) {
		let placed = 0;
		for (const [lineId, amount] of Object.entries(coupon.lineDiscounts ?? {})) {
			if (!Number.isSafeInteger(amount) || amount < 0) {
				throw new Error(
					`Coupon ${coupon.code}'s discount on a line must be a whole number of minor units, 0 or more`,
				);
			}
			if (!sellerOf.has(lineId)) {
				throw new Error(`Coupon ${coupon.code} discounts a line that is not in the cart`);
			}
			// A coupon never moves money between sellers.
			if (sellerOf.get(lineId) !== (coupon.vendorId || undefined)) {
				throw new Error(`Coupon ${coupon.code} discounts another seller's line`);
			}
			placed += amount;
			lineDiscounts.set(lineId, (lineDiscounts.get(lineId) ?? 0) + amount);
		}
		if (placed !== coupon.discountAmount.amount) {
			throw new Error(
				`Coupon ${coupon.code}'s amounts per line (${placed}) do not add up to its discount (${coupon.discountAmount.amount})`,
			);
		}
	}
	const vendorPrices = await loadVendorPrices(ctx, cart.items, currency);
	type Group = Omit<SellerPart, "vendorId" | "shipping" | "tax"> & { discountOnPriced: number };
	const groups = new Map<string | undefined, Group>();
	for (const item of cart.items) {
		const group = groups.get(item.vendorId || undefined) ?? {
			items: 0,
			discount: 0,
			margin: 0,
			discountOnPriced: 0,
		};
		const discount = lineDiscounts.get(item.lineId) ?? 0;
		group.items += item.lineSubtotal.amount;
		group.discount += discount;
		const vendorPrice = vendorPrices.get(item.lineId);
		if (vendorPrice === undefined) {
			group.byPercent = (group.byPercent ?? 0) + item.lineSubtotal.amount - discount;
		} else {
			const owed = vendorPrice * item.quantity;
			if (!Number.isSafeInteger(owed) || owed > item.lineSubtotal.amount) {
				throw new Error(
					`${item.title} is priced below what its vendor is paid. Change its price or its vendor price.`,
				);
			}
			group.vendorPriceTotal = (group.vendorPriceTotal ?? 0) + owed;
			group.margin += item.lineSubtotal.amount - discount - owed;
			group.discountOnPriced += discount;
		}
		groups.set(item.vendorId || undefined, group);
	}
	for (const group of groups.values()) {
		if (group.discount > group.items) {
			throw new Error("A seller's discounts are larger than their items");
		}
	}

	const taxAppliesToShipping =
		(await ctx.kv.get<boolean>("settings:taxAppliesToShipping")) ?? false;
	const sellers = [...groups].map(([vendorId, group]) => {
		const shipping = vendorId
			? (cart.vendorShipping?.find((fee) => fee.vendorId === vendorId)?.amount.amount ?? 0)
			: (cart.shippingMethod?.amount.amount ?? 0);
		const net = group.items - group.discount;
		return { vendorId, ...group, shipping, taxedOn: net + (taxAppliesToShipping ? shipping : 0) };
	});
	// Tax included in the prices is already inside the items and shipping.
	const taxes = divide(
		cart.inclusiveTax ? 0 : cart.taxTotal.amount,
		sellers.map((seller) => seller.taxedOn),
		"tax",
	);

	const paymentFeePercent = (await ctx.kv.get<number>("settings:paymentFeePercent")) ?? 0;
	return sellers.map(({ taxedOn: _taxedOn, discountOnPriced, ...seller }, index) => {
		const tax = taxes[index] ?? 0;
		if (discountOnPriced > 0) {
			// The platform pays the payment fee on all the shopper pays for these
			// lines, this vendor's delivery and tax included.
			const charged = seller.margin + (seller.vendorPriceTotal ?? 0) + seller.shipping + tax;
			// Rounded first, so that 100 × 3.8% is 3.8 and not a hair over.
			const fee = Math.ceil(Number(((charged * paymentFeePercent) / 100).toFixed(6)));
			if (seller.margin < fee) throw new VendorCouponError();
		}
		return { ...seller, tax };
	});
}

/**
 * The per-seller table for `cart`, one row per seller in the order their
 * lines appear: each vendor, and the platform when it has lines of its own.
 * `providerId` says whose payout account each vendor is paid into.
 *
 * `cart` must be the cart checkout has just repriced and recalculated from
 * stored records. Fees and payout accounts are read from the vendor records
 * here.
 *
 * A seller's discount is what the cart's coupons record against their own
 * lines (`AppliedCoupon.lineDiscounts`); the caller has just refreshed the
 * coupons from the stored records. Tax is calculated on the cart
 * as a whole, so it is divided in proportion to what each seller is taxed
 * on. Stripe Tax is not known until Stripe has taken the payment, so it is
 * recorded as zero here.
 *
 * Throws with a merchant-readable message when a vendor is missing or has no
 * active payout account in the cart's currency, when a vendor would be paid
 * nothing, when a line sells for less than its vendor price, when a coupon
 * takes too much of the platform's part (`VendorCouponError`), when a coupon's
 * discount is not placed exactly on its owner's lines, or when the rows do not add up to the cart total. The caller
 * refuses the checkout rather than charge.
 */
export async function computeSellerSplits(
	ctx: PluginContext,
	cart: CartState,
	providerId: string,
): Promise<SellerSplit[]> {
	const currency = cart.currency.trim().toUpperCase();
	if (!/^[A-Z]{3}$/u.test(currency)) {
		throw new Error("Cart currency must be an ISO 4217 code");
	}
	if (cart.total.currency.toUpperCase() !== currency) {
		throw new Error("Cart total currency does not match the cart currency");
	}
	if (!Number.isSafeInteger(cart.total.amount) || cart.total.amount < 0) {
		throw new Error("Cart total must be a non-negative safe integer in minor units");
	}
	const sellers = await sellerParts(ctx, cart);

	const globalFeePercent = (await ctx.kv.get<number>("settings:connectPlatformFeePercent")) ?? 10;
	const splits: SellerSplit[] = [];
	let sum = 0;
	for (const seller of sellers) {
		const part = seller.items - seller.discount + seller.shipping + seller.tax;
		sum += part;
		const amounts = {
			itemsSubtotal: money(currency, seller.items),
			discount: money(currency, seller.discount),
			shipping: money(currency, seller.shipping),
			tax: money(currency, seller.tax),
		};
		if (!seller.vendorId) {
			splits.push({
				...amounts,
				platformFeePercent: 0,
				platformFee: money(currency, 0),
				vendorAmount: money(currency, 0),
			});
			continue;
		}

		const vendor = await getVendor(ctx, seller.vendorId);
		if (!vendor) {
			throw new Error(`Vendor ${seller.vendorId} referenced by the cart was not found`);
		}
		let accountReference: string;
		if (providerId === "stripe") {
			if (!vendor.stripeAccountId) {
				throw new Error(`Vendor ${vendor.name} has no Stripe account`);
			}
			if (!vendor.chargesEnabled) {
				throw new Error(
					`Vendor ${vendor.name} (${vendor.stripeAccountId}) cannot accept charges yet`,
				);
			}
			accountReference = vendor.stripeAccountId;
		} else {
			const account = vendor.paymentAccounts?.[providerId];
			if (!account || !account.accountReference.trim()) {
				throw new Error(
					`Vendor ${vendor.name} has no ${providerId} payout account. Add one in Vendors before taking a split payment.`,
				);
			}
			if (account.status !== "active") {
				throw new Error(
					`Vendor ${vendor.name}'s ${providerId} payout account is ${account.status}, not active`,
				);
			}
			if (account.currency && account.currency.toUpperCase() !== currency) {
				throw new Error(
					`Vendor ${vendor.name}'s ${providerId} account settles in ${account.currency}, but the cart is in ${currency}`,
				);
			}
			accountReference = account.accountReference.trim();
		}

		const feePercent = vendor.platformFeePercent > 0 ? vendor.platformFeePercent : globalFeePercent;
		if (!Number.isFinite(feePercent) || feePercent < 0 || feePercent > 100) {
			throw new Error(`Vendor ${vendor.name} has an invalid platform fee percentage`);
		}
		const platformFee =
			pct(money(currency, seller.byPercent ?? 0), feePercent).amount + seller.margin;
		const vendorAmount = part - platformFee;
		if (!Number.isSafeInteger(vendorAmount) || vendorAmount <= 0) {
			throw new Error(
				`Vendor ${vendor.name}'s share must be positive; check the platform fee, the discount and the line prices`,
			);
		}
		splits.push({
			vendorId: vendor.id,
			...amounts,
			// Zero when no line is paid by percentage.
			platformFeePercent: seller.byPercent === undefined ? 0 : feePercent,
			platformFee: money(currency, platformFee),
			...(seller.vendorPriceTotal !== undefined
				? { vendorPriceTotal: money(currency, seller.vendorPriceTotal) }
				: {}),
			vendorAmount: money(currency, vendorAmount),
			accountReference,
		});
	}

	if (sum !== cart.total.amount) {
		throw new Error(
			`The sellers' amounts (${sum}) do not add up to the cart total (${cart.total.amount})`,
		);
	}
	return splits;
}
