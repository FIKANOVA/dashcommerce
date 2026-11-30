/**
 * Inventory ledger — an append-only audit log of every stock mutation.
 *
 * Every stock movement (order paid, refund or cancel restock, failed-refund
 * reversal, admin adjustment) is one ledger row. Live stock is the stock
 * record's baseline plus the sum of rows since its `baselineAt` (see
 * `inventory/stock.ts`).
 *
 * Backed by `ctx.storage.inventory_ledger` (see `storage-collections.ts`).
 */

import type { PluginContext, StorageCollection } from "emdash";
import { randomId } from "../util/ids";
import type { InventoryLedgerEntry, InventoryLedgerReason } from "../types";

type LedgerStore = StorageCollection<InventoryLedgerEntry>;

function store(ctx: PluginContext): LedgerStore {
	return (ctx.storage as unknown as { inventory_ledger: LedgerStore }).inventory_ledger;
}

export interface PutLedgerInput {
	productId: string;
	variantId?: string;
	delta: number;
	newStockLevel: number;
	reason: InventoryLedgerReason;
	orderId?: string;
	refundId?: string;
	userId?: string;
	note?: string;
}

export async function putLedgerEntry(
	ctx: PluginContext,
	input: PutLedgerInput,
): Promise<InventoryLedgerEntry> {
	const id = randomId();
	const entry: InventoryLedgerEntry = {
		id,
		productId: input.productId,
		...(input.variantId ? { variantId: input.variantId } : {}),
		delta: input.delta,
		newStockLevel: input.newStockLevel,
		reason: input.reason,
		...(input.orderId ? { orderId: input.orderId } : {}),
		...(input.refundId ? { refundId: input.refundId } : {}),
		...(input.userId ? { userId: input.userId } : {}),
		...(input.note ? { note: input.note } : {}),
		createdAt: new Date().toISOString(),
	};
	await store(ctx).put(id, entry);
	return entry;
}

export async function listLedgerForProduct(
	ctx: PluginContext,
	productId: string,
	opts: { limit?: number; cursor?: string } = {},
): Promise<{ items: InventoryLedgerEntry[]; cursor?: string; hasMore: boolean }> {
	const result = await store(ctx).query({
		where: { productId },
		orderBy: { createdAt: "desc" },
		limit: opts.limit ?? 100,
		cursor: opts.cursor,
	});
	return {
		items: result.items.map((r) => ({ ...(r.data as InventoryLedgerEntry), id: r.id })),
		cursor: result.cursor,
		hasMore: result.hasMore,
	};
}

/**
 * Sum of ledger deltas for a product (or one variant) created at or after
 * `since`. Rows for a product's variants don't count towards the product,
 * and the other way round. Reads newest first and stops at `since`.
 */
export async function sumLedgerSince(
	ctx: PluginContext,
	productId: string,
	variantId: string | undefined,
	since: string,
): Promise<number> {
	let total = 0;
	let cursor: string | undefined;
	for (;;) {
		const page = await store(ctx).query({
			where: { productId },
			orderBy: { createdAt: "desc" },
			limit: 100,
			cursor,
		});
		let reachedOlder = false;
		for (const row of page.items) {
			const entry = row.data as InventoryLedgerEntry;
			if (entry.createdAt < since) {
				reachedOlder = true;
				continue;
			}
			if ((entry.variantId ?? undefined) !== variantId) continue;
			total += entry.delta;
		}
		if (reachedOlder || !page.hasMore || !page.cursor) return total;
		cursor = page.cursor;
	}
}

/** The newest ledger row for a product (or one variant), or null. */
export async function latestLedgerEntry(
	ctx: PluginContext,
	productId: string,
	variantId: string | undefined,
): Promise<InventoryLedgerEntry | null> {
	let latest: InventoryLedgerEntry | null = null;
	let cursor: string | undefined;
	for (;;) {
		const page = await store(ctx).query({
			where: { productId },
			orderBy: { createdAt: "desc" },
			limit: 100,
			cursor,
		});
		for (const row of page.items) {
			const entry = row.data as InventoryLedgerEntry;
			if ((entry.variantId ?? undefined) !== variantId) continue;
			if (!latest || entry.createdAt > latest.createdAt) latest = entry;
		}
		// Sorted newest first: the first page with a match holds the newest.
		if (latest || !page.hasMore || !page.cursor) return latest;
		cursor = page.cursor;
	}
}

export async function listLedgerForOrder(
	ctx: PluginContext,
	orderId: string,
): Promise<InventoryLedgerEntry[]> {
	const result = await store(ctx).query({ where: { orderId }, limit: 500 });
	return result.items.map((r) => ({ ...(r.data as InventoryLedgerEntry), id: r.id }));
}
