/**
 * Totals rows shared by the cart, the checkout summary, the thank-you page
 * and the admin's order detail, so each names shipping and tax the same way.
 */

import { type TaxLineLike, taxRows } from "./tax-rows";

interface Money {
	currency: string;
	amount: number;
}

/**
 * The summary's shipping row. With the picker off it names the chosen
 * option, and a zero-priced one reads "Free"; otherwise it's a plain
 * "Shipping" row, shown only when shipping costs something.
 */
export function shippingTotalRow(
	shippingPicker: boolean,
	method: { label: string } | undefined,
	total: Money,
	format: (m: Money) => string,
	pending = false,
): { label: string; value: string } | null {
	if (pending) return { label: "Shipping", value: "Choose an option" };
	if (!shippingPicker && method) {
		return { label: `Shipping · ${method.label}`, value: total.amount > 0 ? format(total) : "Free" };
	}
	return total.amount > 0 ? { label: "Shipping", value: format(total) } : null;
}

/** The amounts an order stores; older orders may lack some of them. */
export interface OrderTotalsLike {
	subtotal?: Money;
	discountTotal?: Money;
	shippingTotal?: Money;
	shippingMethodLabel?: string;
	taxTotal?: Money;
	taxLines?: TaxLineLike[];
	total: Money;
}

export interface OrderTotalsRow {
	label: string;
	amount: Money;
	/** A discount: shown with a minus sign. */
	minus?: boolean;
	/** The grand total. */
	grand?: boolean;
}

/**
 * An order's breakdown: subtotal, discount, shipping, tax lines and total,
 * from what the order stores. A missing amount is left out, never worked
 * out; zero discounts and shipping are left out as the receipt does.
 */
export function orderTotalsRows(order: OrderTotalsLike): OrderTotalsRow[] {
	const rows: OrderTotalsRow[] = [];
	if (order.subtotal) rows.push({ label: "Subtotal", amount: order.subtotal });
	if (order.discountTotal && order.discountTotal.amount > 0) {
		rows.push({ label: "Discount", amount: order.discountTotal, minus: true });
	}
	if (order.shippingTotal && order.shippingTotal.amount > 0) {
		const label = order.shippingMethodLabel ? `Shipping · ${order.shippingMethodLabel}` : "Shipping";
		rows.push({ label, amount: order.shippingTotal });
	}
	if (order.taxTotal) {
		for (const row of taxRows(order.taxLines, order.taxTotal)) rows.push(row);
	}
	rows.push({ label: "Total", amount: order.total, grand: true });
	return rows;
}
