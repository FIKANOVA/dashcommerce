/**
 * The order's breakdown (subtotal, discount, shipping, tax, total) on the
 * thank-you page and the admin's order detail, and the /cart page's
 * shipping row, which names the chosen option as checkout does.
 */

import { describe, expect, it } from "bun:test";
import { renderToStaticMarkup } from "react-dom/server";
import { OrderBreakdown, shipToLine, soldByLabel } from "../src/admin/pages/OrderDetailPage";
import { CartTotals } from "../src/astro/islands/CartPageIsland";
import { OrderTotals } from "../src/astro/islands/OrderSummaryIsland";
import { orderTotalsRows } from "../src/astro/totals-rows";

const kes = (amount: number) => ({ amount, currency: "KES" });

const ORDER = {
	subtotal: kes(200_000),
	discountTotal: kes(20_000),
	shippingTotal: kes(30_000),
	shippingMethodLabel: "Standard delivery",
	taxTotal: kes(33_600),
	taxLines: [{ label: "VAT", rate: 16, amount: kes(33_600) }],
	total: kes(243_600),
};

describe("order breakdown", () => {
	it("lists subtotal, discount, shipping by name, tax by rate and the total", () => {
		expect(orderTotalsRows(ORDER)).toEqual([
			{ label: "Subtotal", amount: kes(200_000) },
			{ label: "Discount", amount: kes(20_000), minus: true },
			{ label: "Shipping · Standard delivery", amount: kes(30_000) },
			{ label: "VAT 16%", amount: kes(33_600) },
			{ label: "Total", amount: kes(243_600), grand: true },
		]);
	});

	it("leaves out zero discounts and shipping, and amounts the order doesn't store", () => {
		expect(
			orderTotalsRows({
				subtotal: kes(100_000),
				discountTotal: kes(0),
				shippingTotal: kes(0),
				taxTotal: kes(0),
				taxLines: [],
				total: kes(100_000),
			}).map((r) => r.label),
		).toEqual(["Subtotal", "Total"]);
		// An order with only a total shows only the total; nothing is worked out.
		expect(orderTotalsRows({ total: kes(100_000) }).map((r) => r.label)).toEqual(["Total"]);
	});

	it("the thank-you page shows the breakdown", () => {
		const html = renderToStaticMarkup(<OrderTotals order={ORDER} />);
		for (const label of ["Subtotal", "Discount", "Shipping · Standard delivery", "VAT 16%", "Total"]) {
			expect(html).toContain(label);
		}
		expect(html).toContain("−KES");
	});

	it("the admin's order detail shows the breakdown", () => {
		const html = renderToStaticMarkup(<OrderBreakdown order={ORDER} />);
		for (const label of ["Subtotal", "Discount", "Shipping · Standard delivery", "VAT 16%", "Total"]) {
			expect(html).toContain(label);
		}
	});
});

describe("/cart shipping row", () => {
	const cart = {
		subtotal: kes(200_000),
		discountTotal: kes(0),
		shippingTotal: kes(30_000),
		taxTotal: kes(0),
		taxLines: [],
		total: kes(230_000),
	};

	it("names the chosen option, as checkout does", () => {
		const html = renderToStaticMarkup(
			<CartTotals cart={{ ...cart, shippingMethod: { label: "Standard delivery" } }} />,
		);
		expect(html).toContain("Shipping · Standard delivery");
	});

	it("reads plain Shipping when no option is chosen", () => {
		const html = renderToStaticMarkup(<CartTotals cart={cart} />);
		expect(html).toContain("<span>Shipping</span>");
	});
});

describe("admin order detail", () => {
	it("names the counter seller, never by user id", () => {
		expect(soldByLabel({ soldByName: "Amina" })).toBe("Amina");
		// Counter sales made before the name was stored.
		expect(soldByLabel({})).toBe("a staff member");
	});

	it("hides Ship to when the order has no street or town", () => {
		expect(shipToLine({ line1: "", city: "", country: "KE" })).toBeNull();
		expect(shipToLine({ line1: "1 Moi Avenue", city: "Nairobi", country: "KE" })).toBe(
			"1 Moi Avenue, Nairobi, KE",
		);
		expect(shipToLine({ line1: "", city: "Nairobi", country: "KE" })).toBe("Nairobi, KE");
	});

	it("names the region on the Ship to line", () => {
		// Kenya's county 30 is stored as its code.
		expect(
			shipToLine({ line1: "Westlands Road 1", city: "Westlands", region: "30", country: "KE" }),
		).toBe("Westlands Road 1, Westlands, Nairobi City, KE");
		expect(shipToLine({ line1: "1 Main St", city: "Austin", region: "TX", country: "US" })).toBe(
			"1 Main St, Austin, Texas, US",
		);
		// A region the table doesn't know shows as stored.
		expect(shipToLine({ line1: "1 Rua A", city: "Lisboa", region: "Lisbon", country: "PT" })).toBe(
			"1 Rua A, Lisboa, Lisbon, PT",
		);
	});
});
