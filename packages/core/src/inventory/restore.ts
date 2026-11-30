/**
 * Stock restoration on refund / order cancel.
 *
 * Symmetric to `inventory/decrement.ts`: appends one positive ledger row
 * (reason `refund`, `order_cancelled` or `restock`) to DashCommerce's live
 * stock. Nothing is written to the product or the variant.
 */

import type { PluginContext } from "emdash";
import { getVariant } from "../products/variants";
import type { InventoryLedgerReason, OrderItem } from "../types";
import { loadProductData } from "./decrement";
import { listLedgerForOrder } from "./ledger";
import { moveStock, readStock, stockTarget } from "./stock";

export interface RestoreInput {
	orderItem: OrderItem;
	quantity: number; // how many units to restore (≤ orderItem.quantity)
	reason: Extract<InventoryLedgerReason, "refund" | "order_cancelled" | "restock">;
	refundId?: string;
	note?: string;
}

export interface RestoreResult {
	newStock: number | null;
}

export async function restoreForOrderItem(
	ctx: PluginContext,
	input: RestoreInput,
): Promise<RestoreResult> {
	const { orderItem, quantity, reason, refundId, note } = input;
	if (quantity <= 0) return { newStock: null };

	const product = await loadProductData(ctx, orderItem.productId);
	const variant = orderItem.variantId ? await getVariant(ctx, orderItem.variantId) : null;
	if (orderItem.variantId && !variant) return { newStock: null };
	if (!product && !variant) return { newStock: null };

	const target = stockTarget(orderItem.productId, product, variant);
	const current = await readStock(ctx, target);
	if (current === null) return { newStock: null };
	const newStock = await moveStock(ctx, target, current, {
		delta: quantity,
		reason,
		orderId: orderItem.orderId,
		...(refundId ? { refundId } : {}),
		...(note ? { note } : {}),
	});
	return { newStock };
}

/**
 * Clamp the units asked back for each order item to what the order still
 * holds out of stock: what it took, less what refunds or a cancel already
 * put back. Read from the ledger, so stock is never put back twice, and an
 * item that took no stock (untracked products, digital items) gets 0.
 */
export async function clampToOutstanding(
	ctx: PluginContext,
	orderId: string,
	wanted: Array<{ orderItem: OrderItem; quantity: number }>,
): Promise<Array<{ orderItem: OrderItem; quantity: number }>> {
	const key = (productId: string, variantId?: string) => `${productId}:${variantId ?? ""}`;
	const out = new Map<string, number>();
	for (const entry of await listLedgerForOrder(ctx, orderId)) {
		const k = key(entry.productId, entry.variantId);
		out.set(k, (out.get(k) ?? 0) - entry.delta);
	}
	return wanted.map(({ orderItem, quantity: asked }) => {
		const k = key(orderItem.productId, orderItem.variantId);
		const quantity = Math.max(0, Math.min(asked, out.get(k) ?? 0));
		out.set(k, (out.get(k) ?? 0) - quantity);
		return { orderItem, quantity };
	});
}

/** The units of each order item the order still holds out of stock (see `clampToOutstanding`). */
export async function outstandingStock(
	ctx: PluginContext,
	orderId: string,
	items: OrderItem[],
): Promise<Array<{ orderItem: OrderItem; quantity: number }>> {
	const all = items.map((orderItem) => ({ orderItem, quantity: orderItem.quantity }));
	return (await clampToOutstanding(ctx, orderId, all)).filter((l) => l.quantity > 0);
}
