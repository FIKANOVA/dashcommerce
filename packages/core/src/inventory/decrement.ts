/**
 * Stock decrement on order-paid (and counter sales, and failed-refund
 * reversals).
 *
 * Live stock is DashCommerce's own (see `inventory/stock.ts`): this reads
 * the live count for the product or variant, refuses an oversell, and
 * appends one ledger row. It never writes stock to the product or the
 * variant, so no product draft revision is created.
 *
 * `belowThreshold` is true when this movement takes the product below its
 * `low_stock_threshold`; the low-stock widget reads live stock directly.
 */

import type { PluginContext } from "emdash";
import { getVariant } from "../products/variants";
import { normalizeProductFields } from "../products/normalize";
import type { InventoryLedgerReason, OrderItem, ProductFields } from "../types";
import { moveStock, readStock, stockTarget } from "./stock";

export interface DecrementResult {
	/** `null` when stock is not tracked for this product/variant. */
	newStock: number | null;
	belowThreshold: boolean;
	/**
	 * `true` when the decrement was skipped because it would have driven
	 * stock below zero AND backorders were not configured. Callers
	 * should treat this as a hard error (order should not be fulfilled)
	 * and escalate — the cart-soft-lock + checkout stock check normally
	 * prevents this from ever firing, so if it does there's either a
	 * concurrent-webhook race (rare: Stripe retries for the same PI
	 * dedupe upstream) or a manual stock adjustment during flight.
	 */
	overSold?: true;
}

export class OversoldError extends Error {
	constructor(
		public readonly productId: string,
		public readonly variantId: string | undefined,
		public readonly requested: number,
		public readonly available: number,
	) {
		super(
			`Oversold: product ${productId}${variantId ? ` variant ${variantId}` : ""} requested ${requested} but only ${available} available`,
		);
		this.name = "OversoldError";
	}
}

export async function loadProductData(
	ctx: PluginContext,
	productId: string,
): Promise<ProductFields | null> {
	if (!ctx.content) return null;
	const record = await ctx.content.get("products", productId);
	if (!record) return null;
	return normalizeProductFields(record.data as Record<string, unknown>);
}

/**
 * Decrement stock for an order item.
 *
 * Guards against oversell: if stock is tracked and the requested
 * decrement would drive it negative, nothing is written and
 * `OversoldError` is thrown. Order-creation callers treat this as a
 * critical error: the merchant should not ship a unit we didn't have.
 *
 * The soft-lock + checkout stock check normally prevent this. Two orders
 * paid at the same moment for the last unit can both pass the check; both
 * rows are then kept (the ledger is append-only), so live stock shows -1
 * rather than silently losing a sale.
 */
export async function decrementForOrderItem(
	ctx: PluginContext,
	orderItem: OrderItem,
	reason: InventoryLedgerReason = "order_paid",
): Promise<DecrementResult> {
	const qty = orderItem.quantity;
	const product = await loadProductData(ctx, orderItem.productId);

	let variant = null;
	if (orderItem.variantId) {
		variant = await getVariant(ctx, orderItem.variantId);
		if (!variant) throw new Error(`Variant ${orderItem.variantId} not found`);
	} else if (!product) {
		return { newStock: null, belowThreshold: false };
	}

	const target = stockTarget(orderItem.productId, product, variant);
	const current = await readStock(ctx, target);
	if (current === null) return { newStock: null, belowThreshold: false };
	if (current < qty) {
		throw new OversoldError(orderItem.productId, orderItem.variantId, qty, current);
	}
	const newStock = await moveStock(ctx, target, current, {
		delta: -qty,
		reason,
		orderId: orderItem.orderId,
	});
	const threshold = variant ? null : (product?.lowStockThreshold ?? null);
	const belowThreshold = threshold !== null && current >= threshold && newStock < threshold;
	return { newStock, belowThreshold };
}
