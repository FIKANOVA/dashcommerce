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
 */

import type { PluginContext, StorageCollection } from "emdash";
import { type Money, money } from "../money";
import type { Order, VendorRepayment } from "../types";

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
 * One row per vendor on a refunded order. Worked out from the order each time,
 * so a refund that later fails clears the debt.
 *
 * Empty for Stripe, which takes the vendor's share back with the refund.
 */
export function vendorDebts(order: Order): VendorDebt[] {
	const refunded = order.refundedTotal.amount;
	if (refunded <= 0 || (order.providerId ?? "stripe") === "stripe") return [];
	const { currency } = order;
	return (order.sellerSplits ?? []).flatMap((split): VendorDebt[] => {
		if (!split.vendorId) return [];
		const saved = order.vendorRepayments?.[split.vendorId];
		// An amount said before a later refund no longer covers what was refunded.
		const said = saved?.refundedTotal === refunded ? saved.owed : undefined;
		const whole = refunded >= order.paidTotal.amount ? split.vendorAmount.amount : undefined;
		const owed = said ?? whole;
		const repaid = saved?.repaid ?? 0;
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

/** Why `input` cannot be saved on `order`, or the vendor's new record. */
export function repaymentUpdate(
	order: Order,
	input: VendorRepaymentInput,
): { error: string } | { vendorId: string; repayment: VendorRepayment } {
	const debt = vendorDebts(order).find((row) => row.vendorId === input.vendorId);
	if (!debt) return { error: "That vendor owes nothing on this order." };
	const whole = (value: unknown): value is number =>
		Number.isSafeInteger(value) && (value as number) >= 0;
	const refunded = order.refundedTotal.amount;
	const { owed = debt.owed?.amount, repaid = debt.repaid.amount } = input;
	if (owed === undefined) return { error: "Say how much the vendor owes first." };
	if (!whole(owed) || owed > refunded) {
		return { error: "The amount owed must be between 0 and what was refunded." };
	}
	if (!whole(repaid) || repaid > owed) {
		return { error: "The amount repaid must be between 0 and what is owed." };
	}
	return {
		vendorId: debt.vendorId,
		repayment: {
			// Kept only when someone said it, so a debt worked out here stays so.
			...(input.owed !== undefined || debt.owed?.amount !== debt.paid.amount
				? { owed, refundedTotal: refunded }
				: {}),
			repaid,
			updatedAt: new Date().toISOString(),
		},
	};
}

export interface OpenRepayment extends VendorDebt {
	orderId: string;
	orderNumber: string;
}

const PAGE = 100;

/** Every order a vendor still owes on, or that needs an amount, newest first. */
export async function openRepayments(ctx: PluginContext): Promise<OpenRepayment[]> {
	const orders = (ctx.storage as unknown as { orders: StorageCollection<Order> }).orders;
	const open: Array<OpenRepayment & { createdAt: string }> = [];
	for (const paymentStatus of ["refunded", "partially-refunded"]) {
		let cursor: string | undefined;
		do {
			const page = await orders.query({
				where: { paymentStatus },
				orderBy: { createdAt: "desc" },
				limit: PAGE,
				...(cursor ? { cursor } : {}),
			});
			for (const { id, data } of page.items) {
				for (const debt of vendorDebts(data)) {
					if (debt.outstanding?.amount === 0) continue;
					open.push({
						...debt,
						orderId: id,
						orderNumber: data.orderNumber,
						createdAt: data.createdAt,
					});
				}
			}
			cursor = page.hasMore ? page.cursor : undefined;
		} while (cursor);
	}
	return open
		.sort((a, b) => b.createdAt.localeCompare(a.createdAt))
		.map(({ createdAt: _createdAt, ...row }) => row);
}
