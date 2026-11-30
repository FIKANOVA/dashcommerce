/**
 * Live stock, owned by DashCommerce.
 *
 * Why: on EmDash 1.6 a plugin's `ctx.content.update` on a collection with
 * revisions (products have them) stages a draft revision instead of
 * changing the live row. Writing stock to the product therefore never
 * changed the live number, and left a stock draft on the product. So
 * DashCommerce keeps the live count itself and never writes stock to
 * content.
 *
 * One stock record per product, or per variant, in `ctx.storage.stock_levels`:
 *
 *   { productId, variantId?, baseline, baselineAt, onHand, updatedAt }
 *
 * - `baseline` is the merchant's number: the product's live `stock_quantity`
 *   (or the variant's `stockQuantity`) when the record was created or last
 *   reset.
 * - Every stock movement is appended to `inventory_ledger` (append-only).
 * - Live stock = baseline + the sum of ledger deltas since `baselineAt`.
 *   Two orders paid together each append their own row, so neither can
 *   overwrite the other's decrement. `onHand` on the record is a cached
 *   copy for listings; it is recomputed from the ledger on every read.
 * - When the merchant's number changes (a product publish with a new
 *   `stock_quantity`, or a variant saved with a new `stockQuantity`), it
 *   becomes the new baseline and earlier ledger rows stop counting. A draft
 *   save doesn't change the live row, so it never resets stock.
 *
 * Records are created lazily on first read, so existing shops need no
 * migration. `locationId` is reserved for multi-location stock.
 */

import type { PluginContext, StorageCollection } from "emdash";
import type { InventoryLedgerReason, ProductFields, ProductVariant } from "../types";
import { putLedgerEntry, sumLedgerSince } from "./ledger";

export interface StockRecord {
	productId: string;
	variantId?: string;
	/** Reserved for multi-location stock. Absent means the shop's only location. */
	locationId?: string;
	/** Cached live count: baseline + ledger deltas since `baselineAt`. */
	onHand: number;
	/** The merchant's number at the last reset. */
	baseline: number;
	/** Ledger rows created at or after this time count towards `onHand`. */
	baselineAt: string;
	updatedAt: string;
}

/** What to read: a product (or one of its variants) and the merchant's number for it. */
export interface StockTarget {
	productId: string;
	variantId?: string;
	/**
	 * The live merchant number: the product's `stock_quantity` (when
	 * `manage_stock` is on) or the variant's `stockQuantity`. `null` means
	 * stock isn't tracked.
	 */
	merchantQuantity: number | null;
}

type StockStore = StorageCollection<StockRecord>;

function store(ctx: PluginContext): StockStore {
	return (ctx.storage as unknown as { stock_levels: StockStore }).stock_levels;
}

/** Storage id of a stock record. A location key can be appended later. */
export function stockKey(productId: string, variantId?: string): string {
	return variantId ? `${productId}:${variantId}` : productId;
}

/** The merchant's number for a product, or null when the product doesn't track stock. */
export function productMerchantQuantity(fields: ProductFields): number | null {
	return fields.manageStock && fields.stockQuantity !== null ? fields.stockQuantity : null;
}

/**
 * Target for a variant when one is given, else for the product. A variant
 * tracks stock when its `stockQuantity` is a number, whatever the product's
 * `manage_stock` says (as before).
 */
export function stockTarget(
	productId: string,
	fields: ProductFields | null,
	variant?: ProductVariant | null,
): StockTarget {
	if (variant) {
		return { productId, variantId: variant.id, merchantQuantity: variant.stockQuantity };
	}
	return { productId, merchantQuantity: fields ? productMerchantQuantity(fields) : null };
}

function freshRecord(target: StockTarget, quantity: number, at: string): StockRecord {
	return {
		productId: target.productId,
		...(target.variantId ? { variantId: target.variantId } : {}),
		onHand: quantity,
		baseline: quantity,
		baselineAt: at,
		updatedAt: at,
	};
}

/**
 * The stock record for a target, created from the merchant's number on
 * first use, and reset when that number no longer matches the baseline.
 * Returns null when stock isn't tracked.
 */
async function currentRecord(
	ctx: PluginContext,
	target: StockTarget,
	now: Date,
): Promise<StockRecord | null> {
	if (target.merchantQuantity === null) return null;
	const key = stockKey(target.productId, target.variantId);
	const existing = await store(ctx).get(key);
	if (existing && existing.baseline === target.merchantQuantity) return existing;
	const fresh = freshRecord(target, target.merchantQuantity, now.toISOString());
	await store(ctx).put(key, fresh);
	return fresh;
}

/**
 * Live stock for a target: baseline + ledger deltas since the baseline.
 * `null` when stock isn't tracked. Refreshes the cached `onHand`.
 */
export async function readStock(
	ctx: PluginContext,
	target: StockTarget,
	now: Date = new Date(),
): Promise<number | null> {
	const record = await currentRecord(ctx, target, now);
	if (!record) return null;
	const moved = await sumLedgerSince(ctx, target.productId, target.variantId, record.baselineAt);
	const onHand = record.baseline + moved;
	if (onHand !== record.onHand) {
		await store(ctx).put(stockKey(target.productId, target.variantId), {
			...record,
			onHand,
			updatedAt: now.toISOString(),
		});
	}
	return onHand;
}

export interface MoveInput {
	delta: number;
	reason: InventoryLedgerReason;
	orderId?: string;
	refundId?: string;
	userId?: string;
	note?: string;
}

/**
 * Record a stock movement: one ledger row, appended. `before` is the live
 * count the caller read; it only fills the row's `newStockLevel` and the
 * cached `onHand`, so a concurrent movement can't be lost.
 */
export async function moveStock(
	ctx: PluginContext,
	target: StockTarget,
	before: number,
	move: MoveInput,
): Promise<number> {
	const after = before + move.delta;
	await putLedgerEntry(ctx, {
		productId: target.productId,
		...(target.variantId ? { variantId: target.variantId } : {}),
		delta: move.delta,
		newStockLevel: after,
		reason: move.reason,
		...(move.orderId ? { orderId: move.orderId } : {}),
		...(move.refundId ? { refundId: move.refundId } : {}),
		...(move.userId ? { userId: move.userId } : {}),
		...(move.note ? { note: move.note } : {}),
	});
	const key = stockKey(target.productId, target.variantId);
	const record = await store(ctx).get(key);
	if (record) {
		await store(ctx).put(key, { ...record, onHand: after, updatedAt: new Date().toISOString() });
	}
	return after;
}

/**
 * Admin: set live stock to `quantity`. Appended to the ledger as an
 * adjustment (the difference), so a sale at the same moment still counts.
 * Returns null when stock isn't tracked for the target.
 */
export async function setStock(
	ctx: PluginContext,
	target: StockTarget,
	quantity: number,
	opts: { userId?: string; note?: string } = {},
): Promise<number | null> {
	const before = await readStock(ctx, target);
	if (before === null) return null;
	if (before === quantity) return before;
	return moveStock(ctx, target, before, {
		delta: quantity - before,
		reason: "admin_adjustment",
		...(opts.userId ? { userId: opts.userId } : {}),
		...(opts.note ? { note: opts.note } : {}),
	});
}

/**
 * A product was published (or saved straight to live). If its live
 * `stock_quantity` differs from the record's baseline, that number becomes
 * the new baseline now; earlier ledger rows stop counting. `fields` must
 * come from the product's live row, never a draft.
 */
export async function resetFromLiveProduct(
	ctx: PluginContext,
	productId: string,
	fields: ProductFields,
	now: Date = new Date(),
): Promise<"created" | "reset" | "unchanged" | "untracked"> {
	const quantity = productMerchantQuantity(fields);
	if (quantity === null) return "untracked";
	const key = stockKey(productId);
	const existing = await store(ctx).get(key);
	if (existing && existing.baseline === quantity) return "unchanged";
	await store(ctx).put(key, freshRecord({ productId, merchantQuantity: quantity }, quantity, now.toISOString()));
	return existing ? "reset" : "created";
}

/**
 * How many units a shopper may buy: 0 when sold out, the live count when
 * stock is tracked and backorders are off, or null for no limit. Follows
 * the merchant's `stock_status` ("Out of stock" stops sales unless
 * backorders are "yes"), like checkout does.
 */
export function buyableQuantity(fields: ProductFields, onHand: number | null): number | null {
	if (fields.stockStatus === "outofstock" && fields.backorders !== "yes") return 0;
	if (onHand !== null && fields.backorders === "no") return Math.max(0, onHand);
	return null;
}

/** Shopper-facing message when `wanted` units can't be bought, else null. */
export function shortfallMessage(buyable: number | null, wanted: number): string | null {
	if (buyable === null || wanted <= buyable) return null;
	if (buyable === 0) return "This product is out of stock.";
	return `Only ${buyable} left in stock.`;
}
