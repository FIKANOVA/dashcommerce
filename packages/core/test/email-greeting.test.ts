/**
 * Receipt and refund emails greet the customer by first name, but a counter
 * sale's order carries the counter's stand-in name ("Counter sale"), which
 * is no one's name: those emails open with a neutral "Hello," instead.
 */

import { describe, expect, it } from "bun:test";
import { greetAddress } from "../src/emails/format";
import { composeOrderReceipt } from "../src/emails/receipt";
import { composeRefundReceipt } from "../src/emails/refund";
import type { Address, Order, Refund } from "../src/types";

const kes = (amount: number) => ({ amount, currency: "KES" });

function address(firstName: string, lastName: string): Address {
	return { firstName, lastName, line1: "", city: "", region: "", postalCode: "", country: "KE" };
}

function order(billing: Address): Order {
	return {
		id: "ord_1",
		orderNumber: "000042",
		status: "processing",
		paymentStatus: "paid",
		customerEmail: "fan@example.com",
		currency: "KES",
		billingAddress: billing,
		shippingAddress: billing,
		subtotal: kes(160_000),
		discountTotal: kes(0),
		shippingTotal: kes(0),
		taxTotal: kes(0),
		total: kes(160_000),
		paidTotal: kes(160_000),
		refundedTotal: kes(0),
		taxLines: [],
		couponCodes: [],
		stripePaymentIntentId: "pay_1",
		createdAt: "2026-11-30T00:00:00.000Z",
		updatedAt: "2026-11-30T00:00:00.000Z",
	} as unknown as Order;
}

const refund = { id: "ref_1", orderId: "ord_1", amount: kes(160_000) } as unknown as Refund;

describe("email greeting", () => {
	it("greets a named customer by first name", () => {
		expect(greetAddress(address("Wanjiku", "Mwangi"))).toBe("Hi Wanjiku,");
	});

	it("is neutral for the counter's stand-in name or no name", () => {
		expect(greetAddress(address("Counter", "sale"))).toBe("Hello,");
		expect(greetAddress(address("", ""))).toBe("Hello,");
		expect(greetAddress(address("  ", ""))).toBe("Hello,");
	});

	it("a counter sale's receipt and refund emails don't say Hi Counter", () => {
		const counter = order(address("Counter", "sale"));
		const receipt = composeOrderReceipt({ order: counter, items: [], siteName: "Corner Shop" });
		const refunded = composeRefundReceipt({ order: counter, refund, siteName: "Corner Shop" });
		for (const email of [receipt, refunded]) {
			expect(email.text).toStartWith("Hello,");
			expect(email.text).not.toContain("Counter");
			expect(email.html).not.toContain("Hi Counter");
		}
	});

	it("an online order's receipt still uses the first name", () => {
		const receipt = composeOrderReceipt({
			order: order(address("Wanjiku", "Mwangi")),
			items: [],
			siteName: "Corner Shop",
		});
		expect(receipt.text).toStartWith("Hi Wanjiku,");
	});
});
