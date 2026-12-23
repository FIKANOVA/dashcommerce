/** What the order page and the Vendors page show about vendor debts. */
import { describe, expect, it } from "bun:test";
import { renderToStaticMarkup } from "react-dom/server";
import { RepaymentForm, VendorRepaymentsCard } from "../src/admin/pages/VendorRepaymentsCard";
import { OpenRepaymentsTable } from "../src/admin/pages/OpenRepaymentsCard";
import type { VendorDebt } from "../src/vendors/repayments";

const kes = (amount: number) => ({ amount, currency: "KES" });
const known: VendorDebt = {
	vendorId: "v1",
	paid: kes(45_000),
	owed: kes(45_000),
	repaid: kes(5_000),
	outstanding: kes(40_000),
};
const unknown: VendorDebt = {
	...known,
	vendorId: "v2",
	owed: null,
	repaid: kes(0),
	outstanding: null,
};
const plain = (html: string) => html.replace(/<[^>]+>/g, "|").replace(/\u00a0/g, " ");

function card(debts: VendorDebt[], canEdit = true) {
	return renderToStaticMarkup(
		<VendorRepaymentsCard
			orderId="ord_1"
			debts={debts}
			vendorNames={{ v1: "Print Works" }}
			canEdit={canEdit}
			onSaved={() => {}}
		/>,
	);
}

describe("the order page", () => {
	it("shows nothing when no vendor owes anything", () => {
		expect(card([])).toBe("");
	});

	it("shows what is owed, repaid and left, and asks for an unknown amount", () => {
		const text = plain(card([known, unknown]));
		expect(text).toContain("Print Works");
		expect(text).toContain("KES 400.00");
		expect(text).toContain("Say how much");
	});

	it("gives an editor no way to change it", () => {
		expect(card([known])).toContain("<button");
		expect(card([known], false)).not.toContain("<button");
	});

	it("fills the form with what is known, each field with its label", () => {
		const html = renderToStaticMarkup(
			<RepaymentForm
				orderId="ord_1"
				debt={known}
				vendorName="Print Works"
				onClose={() => {}}
				onSaved={() => {}}
			/>,
		);
		for (const [id, value] of [
			["dc-vendor-owes", "450"],
			["dc-vendor-repaid", "50"],
		]) {
			expect(html).toContain(`for="${id}"`);
			expect(html.match(new RegExp(`<input[^>]*id="${id}"[^>]*>`))?.[0]).toContain(
				`value="${value}"`,
			);
		}
	});

	it("says when a vendor has repaid more than they owe", () => {
		const over = { ...known, owed: kes(0), outstanding: kes(0) };
		expect(plain(card([over]))).toMatch(/Repaid \|KES 50\.00\| too much/);
	});
});

describe("the Vendors page", () => {
	it("lists each debt with a link to its order", () => {
		const html = renderToStaticMarkup(
			<OpenRepaymentsTable
				items={[{ ...unknown, orderId: "ord/1", orderNumber: "1001", vendorName: "Print Works" }]}
			/>,
		);
		expect(html).toContain('href="./orders#/orders/ord%2F1"');
		expect(plain(html)).toContain("Print Works");
		expect(plain(html)).toContain("Not set");
	});

	it("says when nobody owes anything", () => {
		expect(plain(renderToStaticMarkup(<OpenRepaymentsTable items={[]} />))).toContain(
			"No vendor owes",
		);
	});
});
