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
 * Rows for exactly one product (no variant) or one variant, newest first.
 * Product-level rows have no `variantId`, which EmDash's storage matches
 * with `variantId: null` (IS NULL).
 */
export async function* ledgerNewestFirst(
	ctx: PluginContext,
	productId: string,
	variantId: string | undefined,
): AsyncGenerator<InventoryLedgerEntry> {
	let cursor: string | undefined;
	for (;;) {
		const page = await store(ctx).query({
			where: { productId, variantId: variantId ?? null },
			orderBy: { createdAt: "desc" },
			limit: 100,
			cursor,
		});
		// Stand-ins and older stores may not sort: sort each page.
		const rows = page.items
			.map((r) => r.data as InventoryLedgerEntry)
			.filter((e) => (e.variantId ?? undefined) === variantId)
			.sort((x, y) => (x.createdAt < y.createdAt ? 1 : x.createdAt > y.createdAt ? -1 : 0));
		for (const row of rows) yield row;
		if (!page.hasMore || !page.cursor) return;
		cursor = page.cursor;
	}
}

export interface LedgerScan {
	/** Sum of deltas of rows created at or after `since`. */
	sum: number;
	/** How many rows that was. */
	count: number;
	/** The part of `sum` from rows created before `settledBefore`. */
	settledSum: number;
	/** Newest `createdAt` among those settled rows, or null if none. */
	newestSettledAt: string | null;
}

/**
 * Sum the rows for one product or variant created at or after `since`.
 * Rows created before `settledBefore` are also summed apart, so the caller
 * can roll them into the stock record's baseline.
 */
export async function scanLedgerSince(
	ctx: PluginContext,
	productId: string,
	variantId: string | undefined,
	since: string,
	settledBefore: string,
): Promise<LedgerScan> {
	const scan: LedgerScan = { sum: 0, count: 0, settledSum: 0, newestSettledAt: null };
	for await (const entry of ledgerNewestFirst(ctx, productId, variantId)) {
		if (entry.createdAt < since) break;
		scan.sum += entry.delta;
		scan.count += 1;
		if (entry.createdAt < settledBefore) {
			scan.settledSum += entry.delta;
			if (!scan.newestSettledAt || entry.createdAt > scan.newestSettledAt) {
				scan.newestSettledAt = entry.createdAt;
			}
		}
	}
	return scan;
}

export async function listLedgerForOrder(
	ctx: PluginContext,
	orderId: string,
): Promise<InventoryLedgerEntry[]> {
	const result = await store(ctx).query({ where: { orderId }, limit: 500 });
	return result.items.map((r) => ({ ...(r.data as InventoryLedgerEntry), id: r.id }));
}
