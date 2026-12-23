/**
 * What a vendor owes the shop after a refund.
 *
 * A refund on a split payment comes out of the shop's balance and the vendor
 * keeps their share, so the shop claims it back outside DashCommerce. This
 * keeps the record: it moves no money.
 *
 * A refund names an amount, not the items it is for. When the whole order is
 * refunded, each vendor owes what they were paid. For part of an order an
 * admin says how much, and until then the amount is unknown.
 *
 * What an admin records has its own collection. Refunds, disputes and status
 * changes write the whole order back, some of them after waiting for the
 * payment provider, and would drop an amount saved on it in the meantime.
 */

import type { PluginContext, StorageCollection } from "emdash";
import { type Money, money } from "../money";
import type { Order, VendorRepayment } from "../types";
import { getVendor } from "./onboarding";

export interface VendorDebt {
	vendorId: string;
	/** What the vendor was paid for the order. */
	paid: Money;
	/** Null when part of the order was refunded and nobody has said how much of it is theirs. */
	owed: Money | null;
	repaid: Money;
	/** `owed − repaid`, never below 0. Null when `owed` is. */
	outstanding: Money | null;
}

/**
 * How much of the order was refunded, or null when nothing was. An admin
 * marks a refund made in the provider's dashboard by hand, which changes the
 * status and leaves `refundedTotal` as it was: a part refund marked that way
 * is `{ amount: 0, whole: false }`, its size unknown.
 */
function refundOf(order: Order): { amount: number; whole: boolean } | null {
	const paid = order.paidTotal.amount;
	const refunded = order.refundedTotal.amount;
	if (order.status === "refunded" || (refunded > 0 && refunded >= paid)) {
		return { amount: Math.max(paid, refunded), whole: true };
	}
	if (refunded > 0 || order.status === "partially-refunded") {
		return { amount: refunded, whole: false };
	}
	return null;
}

/** The amount an admin said, unless a later refund has made it out of date. */
function saidOwed(saved: VendorRepayment | undefined, refunded: number): number | undefined {
	return saved?.refundedTotal === refunded ? saved.owed : undefined;
}

/**
 * One row per vendor on a refunded order. Worked out from the order each time,
 * so a refund that later fails clears the debt. A vendor who had already
 * repaid something stays listed, owing nothing.
 *
 * Empty for Stripe, which takes the vendor's share back with the refund.
 */
export function vendorDebts(order: Order, saved: readonly VendorRepayment[]): VendorDebt[] {
	if ((order.providerId ?? "stripe") === "stripe") return [];
	const { currency } = order;
	const refund = refundOf(order);
	return (order.sellerSplits ?? []).flatMap((split): VendorDebt[] => {
		const paid = split.vendorAmount.amount;
		if (!split.vendorId || paid <= 0) return [];
		const record = saved.find((row) => row.vendorId === split.vendorId);
		const repaid = record?.repaid ?? 0;
		if (!refund && repaid === 0) return [];
		const owed = refund
			? (saidOwed(record, refund.amount) ?? (refund.whole ? paid : undefined))
			: 0;
		return [
			{
				vendorId: split.vendorId,
				paid: split.vendorAmount,
				owed: owed === undefined ? null : money(currency, owed),
				repaid: money(currency, repaid),
				outstanding: owed === undefined ? null : money(currency, Math.max(0, owed - repaid)),
			},
		];
	});
}

export interface VendorRepaymentInput {
	vendorId?: unknown;
	/** What the vendor owes, in minor units. Left out, it stays as it is. */
	owed?: unknown;
	/** All the vendor has repaid so far, in minor units. Left out, it stays as it is. */
	repaid?: unknown;
}

const isAmount = (value: unknown): value is number =>
	Number.isSafeInteger(value) && (value as number) >= 0;

/** Why `input` cannot be saved for `order`, or the vendor's new record. */
export function repaymentUpdate(
	order: Order,
	saved: readonly VendorRepayment[],
	input: VendorRepaymentInput,
): { error: string } | { repayment: VendorRepayment } {
	const debts = vendorDebts(order, saved);
	const debt = debts.find((row) => row.vendorId === input.vendorId);
	if (!debt) return { error: "That vendor owes nothing on this order." };
	if (input.owed === undefined && input.repaid === undefined) {
		return { error: "Send the amount owed, the amount repaid, or both." };
	}
	const refund = refundOf(order);
	// A part refund marked by hand has no amount to hold the debt to.
	const most = refund ? Math.min(debt.paid.amount, refund.amount || debt.paid.amount) : 0;
	const { owed = debt.owed?.amount, repaid = debt.repaid.amount } = input;
	if (owed === undefined) return { error: "Say how much the vendor owes first." };
	if (!isAmount(owed) || owed > most) {
		return {
			error:
				"The amount owed must be between 0 and what the vendor was paid, and no more than was refunded.",
		};
	}
	const others = debts.reduce((sum, row) => sum + (row === debt ? 0 : (row.owed?.amount ?? 0)), 0);
	if (refund && refund.amount > 0 && owed + others > refund.amount) {
		return { error: "Vendors cannot owe more between them than was refunded." };
	}
	if (!isAmount(repaid) || repaid > owed) {
		return { error: "The amount repaid must be between 0 and what is owed." };
	}
	const record = saved.find((row) => row.vendorId === debt.vendorId);
	const said = refund && (input.owed !== undefined ? owed : saidOwed(record, refund.amount));
	return {
		repayment: {
			orderId: order.id,
			vendorId: debt.vendorId,
			// Only an amount somebody said is kept, so one worked out here stays so.
			...(refund && typeof said === "number" ? { owed: said, refundedTotal: refund.amount } : {}),
			repaid,
			updatedAt: new Date().toISOString(),
		},
	};
}

function repaymentsStore(ctx: PluginContext): StorageCollection<VendorRepayment> {
	return (ctx.storage as unknown as { vendor_repayments: StorageCollection<VendorRepayment> })
		.vendor_repayments;
}

const recordId = (orderId: string, vendorId: string) => `${orderId}:${vendorId}`;

/** Ids per read, within D1's limit of 100 values in one query. */
const ID_BATCH = 50;

/** What admins recorded on these orders, by order id. */
async function loadRepayments(
	ctx: PluginContext,
	orders: readonly Order[],
): Promise<Map<string, VendorRepayment[]>> {
	const ids = orders.flatMap((order) =>
		(order.sellerSplits ?? []).flatMap((split) =>
			split.vendorId ? [recordId(order.id, split.vendorId)] : [],
		),
	);
	const byOrder = new Map<string, VendorRepayment[]>();
	for (let i = 0; i < ids.length; i += ID_BATCH) {
		const rows = await repaymentsStore(ctx).getMany(ids.slice(i, i + ID_BATCH));
		for (const row of rows.values()) {
			byOrder.set(row.orderId, [...(byOrder.get(row.orderId) ?? []), row]);
		}
	}
	return byOrder;
}

export async function orderVendorDebts(ctx: PluginContext, order: Order): Promise<VendorDebt[]> {
	return vendorDebts(order, (await loadRepayments(ctx, [order])).get(order.id) ?? []);
}

/** Save what an admin recorded. Never writes the order. */
export async function saveRepayment(
	ctx: PluginContext,
	order: Order,
	input: VendorRepaymentInput,
): Promise<{ error: string } | { repayment: VendorRepayment; vendorDebts: VendorDebt[] }> {
	const saved = (await loadRepayments(ctx, [order])).get(order.id) ?? [];
	const result = repaymentUpdate(order, saved, input);
	if ("error" in result) return result;
	const { repayment } = result;
	await repaymentsStore(ctx).put(recordId(order.id, repayment.vendorId), repayment);
	return {
		repayment,
		vendorDebts: vendorDebts(order, [
			...saved.filter((row) => row.vendorId !== repayment.vendorId),
			repayment,
		]),
	};
}

export interface OpenRepayment extends VendorDebt {
	orderId: string;
	orderNumber: string;
	/** Unset when the vendor's record is gone. */
	vendorName?: string;
}

const PAGE = 100;

/**
 * Refunded orders. `paymentStatus` finds those whose own status moved on
 * (completed, on hold); `status` finds refunds marked by hand.
 */
const REFUNDED = ["paymentStatus", "status"].flatMap((field) =>
	["refunded", "partially-refunded"].map((value) => ({ [field]: value })),
);

/** Every order a vendor still owes on, or that needs an amount, newest first. */
export async function openRepayments(ctx: PluginContext): Promise<OpenRepayment[]> {
	const store = (ctx.storage as unknown as { orders: StorageCollection<Order> }).orders;
	const orders = new Map<string, Order>();
	for (const where of REFUNDED) {
		let cursor: string | undefined;
		do {
			// Sorted below: `orderBy` fails on Postgres (see `queryOrders`).
			const page = await store.query({ where, limit: PAGE, ...(cursor ? { cursor } : {}) });
			for (const { id, data } of page.items) {
				if (vendorDebts(data, []).length > 0) orders.set(id, { ...data, id });
			}
			cursor = page.hasMore ? page.cursor : undefined;
		} while (cursor);
	}

	const newest = [...orders.values()].sort((a, b) => b.createdAt.localeCompare(a.createdAt));
	const saved = await loadRepayments(ctx, newest);
	const open = newest.flatMap((order) =>
		vendorDebts(order, saved.get(order.id) ?? [])
			.filter((debt) => debt.outstanding?.amount !== 0)
			.map((debt) => ({ ...debt, orderId: order.id, orderNumber: order.orderNumber })),
	);
	const names = new Map<string, string>();
	for (const vendorId of new Set(open.map((row) => row.vendorId))) {
		const vendor = await getVendor(ctx, vendorId);
		if (vendor) names.set(vendorId, vendor.name);
	}
	return open.map((row) => {
		const vendorName = names.get(row.vendorId);
		return vendorName ? { ...row, vendorName } : row;
	});
}
