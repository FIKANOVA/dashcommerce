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
 * migration: a first record counts the ledger rows that never reached the
 * live number (see `firstRecord`). Reads that sum many rows roll the old
 * ones into the baseline, so a read stays short. `locationId` is reserved for multi-location stock.
 */

import type { PluginContext, StorageCollection } from "emdash";
import type { InventoryLedgerReason, ProductFields, ProductVariant } from "../types";
import { ledgerNewestFirst, putLedgerEntry, scanLedgerSince } from "./ledger";

export interface StockRecord {
	productId: string;
	variantId?: string;
	/** Reserved for multi-location stock. Absent means the shop's only location. */
	locationId?: string;
	/** Live count when the record was last written (not kept up to date). */
	onHand: number;
	/**
	 * The count at `baselineAt`. Starts as the merchant's number; a roll-up
	 * folds old ledger rows into it.
	 */
	baseline: number;
	/** Ledger rows created at or after this time count on top of `baseline`. */
	baselineAt: string;
	/**
	 * The merchant's number this record follows. When the live number
	 * differs, the merchant changed it and stock resets. Absent on records
	 * written before roll-ups, where it equals `baseline`.
	 */
	merchantQuantity?: number;
	/** When the merchant's number was last taken as the count. */
	resetAt?: string;
	updatedAt: string;
}

/** Rows a read sums before it rolls the older ones into the baseline. */
export const ROLLUP_ROWS = 50;
/**
 * Only rows at least this old are rolled up, so a row still being written
 * (its time is set before it is stored) is never folded in and lost.
 */
export const ROLLUP_SETTLE_MS = 60_000;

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

function recordFor(
	target: StockTarget,
	quantity: number,
	baseline: number,
	baselineAt: string,
	now: string,
): StockRecord {
	return {
		productId: target.productId,
		...(target.variantId ? { variantId: target.variantId } : {}),
		onHand: baseline,
		baseline,
		baselineAt,
		merchantQuantity: quantity,
		resetAt: now,
		updatedAt: now,
	};
}

function followedNumber(record: StockRecord): number {
	return record.merchantQuantity ?? record.baseline;
}

/** One millisecond after `iso`, as ISO. */
function justAfter(iso: string): string {
	return new Date(Date.parse(iso) + 1).toISOString();
}

/**
 * A record for a product or variant that has none yet.
 *
 * Shops upgrading from a version that wrote stock to the product: on
 * EmDash 1.6 those writes became drafts, so ledger rows never reached the
 * live number. Each row recorded `newStockLevel` = the number it read +
 * `delta`, so `newStockLevel - delta` is the live number when it was
 * written. Reading the ledger newest first, the rows written against the
 * same number are counted; the first row written against another number
 * marks where the merchant set it, and older rows don't count. Only the
 * ledger is used, so a later unrelated publish doesn't hide those sales.
 *
 * - Usually that number is today's live number.
 * - Guard against counting twice: where the old writes did reach the live
 *   number (a collection without revisions, or a variant in plugin
 *   storage), rows chain (each read the level the one before wrote) and
 *   the newest wrote today's live number. Nothing is added then.
 * - A publish that pushed a stale stock draft live also leaves the newest
 *   row's level as the live number, but the rows don't chain: they all
 *   read the earlier number. Those rows are counted from that number.
 *
 * The rows counted are folded into `baseline`, with `baselineAt` just after
 * the newest row, so later reads start there.
 */
async function firstRecord(ctx: PluginContext, target: StockTarget, now: Date): Promise<StockRecord> {
	const quantity = target.merchantQuantity as number;
	const nowIso = now.toISOString();
	const rows = ledgerNewestFirst(ctx, target.productId, target.variantId);
	const first = await rows.next();
	if (first.done) return recordFor(target, quantity, quantity, nowIso, nowIso);
	const newest = first.value;
	const after = justAfter(newest.createdAt);
	const second = await rows.next();
	const readOf = (r: { newStockLevel: number; delta: number }) => r.newStockLevel - r.delta;

	let anchor = quantity;
	if (newest.newStockLevel === quantity) {
		const chained = second.done || second.value.newStockLevel === readOf(newest);
		if (chained) {
			await rows.return(undefined);
			return recordFor(target, quantity, quantity, after, nowIso);
		}
		anchor = readOf(newest);
	}
	let moved = 0;
	let row: IteratorResult<{ newStockLevel: number; delta: number }> = first;
	let next: IteratorResult<{ newStockLevel: number; delta: number }> = second;
	while (!row.done && readOf(row.value) === anchor) {
		moved += row.value.delta;
		row = next;
		next = row.done ? row : await rows.next();
	}
	await rows.return(undefined);
	return recordFor(target, quantity, anchor + moved, after, nowIso);
}

/**
 * Conditional-write calls EmDash 1.6's plugin storage offers. Older EmDash
 * versions don't have them, so they're optional and checked at run time.
 */
interface VersionedStore {
	getVersioned?(key: string): Promise<{ value: StockRecord; revision: string } | null>;
	compareAndSet?(
		key: string,
		expected: string | null,
		data: StockRecord,
	): Promise<{ applied: boolean }>;
}

interface Versioned {
	record: StockRecord;
	/** Storage revision for a conditional write, or null when the store has none. */
	revision: string | null;
}

async function getRecord(ctx: PluginContext, key: string): Promise<Versioned | null> {
	const s = store(ctx) as StockStore & VersionedStore;
	if (typeof s.getVersioned === "function") {
		const v = await s.getVersioned(key);
		return v ? { record: v.value, revision: v.revision } : null;
	}
	const record = await s.get(key);
	return record ? { record, revision: null } : null;
}

/**
 * Write only if the record is still at `expected` (null: still absent).
 * Returns false when someone else wrote first, or when the store can't do
 * conditional writes (the write is then skipped, never forced).
 */
async function writeIf(
	ctx: PluginContext,
	key: string,
	expected: string | null,
	data: StockRecord,
): Promise<boolean> {
	const s = store(ctx) as StockStore & VersionedStore;
	if (typeof s.compareAndSet !== "function") {
		if (expected !== null) return false;
		await s.put(key, data);
		return true;
	}
	return (await s.compareAndSet(key, expected, data)).applied;
}

/**
 * The stock record for a target: created on first use (see `firstRecord`),
 * and reset to the merchant's number when that number changed. Returns
 * null when stock isn't tracked. `revision` is null after a reset.
 */
async function currentRecord(
	ctx: PluginContext,
	target: StockTarget,
	now: Date,
): Promise<Versioned | null> {
	if (target.merchantQuantity === null) return null;
	const key = stockKey(target.productId, target.variantId);
	const got = await getRecord(ctx, key);
	if (got && followedNumber(got.record) === target.merchantQuantity) return got;
	if (got) {
		// The merchant changed the number: it is the count from now.
		const nowIso = now.toISOString();
		const reset = recordFor(target, target.merchantQuantity, target.merchantQuantity, nowIso, nowIso);
		if (got.revision !== null) {
			// Only if nobody reset it since we read it: a second reset would move
			// the baseline past a sale made in between and stop counting it.
			await writeIf(ctx, key, got.revision, reset);
			return (await getRecord(ctx, key)) ?? { record: reset, revision: null };
		}
		await store(ctx).put(key, reset);
		return { record: reset, revision: null };
	}
	const fresh = await firstRecord(ctx, target, now);
	if (await writeIf(ctx, key, null, fresh)) return getRecord(ctx, key);
	// Another reader created it at the same moment: use theirs.
	return getRecord(ctx, key);
}

/** Live stock and the record it was counted from. */
export interface StockReading {
	onHand: number;
	record: StockRecord;
}

/**
 * Live stock for a target with its record, or null when untracked.
 *
 * When more than `ROLLUP_ROWS` rows were summed, rows older than
 * `ROLLUP_SETTLE_MS` are folded into the baseline with a conditional write:
 * the count stays the same, later reads scan fewer rows, and of two readers
 * rolling up at once only one write lands.
 */
export async function readStockDetail(
	ctx: PluginContext,
	target: StockTarget,
	now: Date = new Date(),
): Promise<StockReading | null> {
	const got = await currentRecord(ctx, target, now);
	if (!got) return null;
	const { record, revision } = got;
	const settledBefore = new Date(now.getTime() - ROLLUP_SETTLE_MS).toISOString();
	const scan = await scanLedgerSince(
		ctx,
		target.productId,
		target.variantId,
		record.baselineAt,
		settledBefore,
	);
	const onHand = record.baseline + scan.sum;
	if (scan.count > ROLLUP_ROWS && scan.newestSettledAt && revision !== null) {
		const rolled: StockRecord = {
			...record,
			onHand,
			baseline: record.baseline + scan.settledSum,
			baselineAt: justAfter(scan.newestSettledAt),
			updatedAt: now.toISOString(),
		};
		await writeIf(ctx, stockKey(target.productId, target.variantId), revision, rolled);
	}
	return { onHand, record };
}

/**
 * Live stock for a target: baseline + ledger deltas since the baseline.
 * `null` when stock isn't tracked.
 */
export async function readStock(
	ctx: PluginContext,
	target: StockTarget,
	now: Date = new Date(),
): Promise<number | null> {
	return (await readStockDetail(ctx, target, now))?.onHand ?? null;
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
 * count the caller read; it only fills the row's `newStockLevel`. The
 * record isn't rewritten, so a concurrent movement can't be lost.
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
 * `stock_quantity` differs from the number the record follows, that number
 * becomes the count now; earlier ledger rows stop counting. With no record
 * yet, one is created from the ledger (see `firstRecord`), never "now". `fields` must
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
	const existing = await getRecord(ctx, stockKey(productId));
	if (existing && followedNumber(existing.record) === quantity) return "unchanged";
	await currentRecord(ctx, { productId, merchantQuantity: quantity }, now);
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
