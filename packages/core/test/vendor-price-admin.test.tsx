/** What the shop and the vendor are shown about a vendor price. */
import { describe, expect, it } from "bun:test";
import { renderToStaticMarkup } from "react-dom/server";
import { fields } from "../src/admin/entry";
import { PriceMapEditor } from "../src/admin/fields/PriceMapInput";
import { SellersCard } from "../src/admin/pages/OrderDetailPage";
import { tabForKey } from "../src/admin/pages/SettingsPage";
import { composeVendorOrder } from "../src/emails/vendor-order";
import dashcommerce from "../src/index";
import { createPlugin } from "../src/sandbox-entry";
import { defineProductsCollection } from "../src/seed/products-collection";
import type { Order, SellerSplit, Vendor } from "../src/types";

const kes = (amount: number) => ({ amount, currency: "KES" });
const split: SellerSplit = {
	vendorId: "v1",
	itemsSubtotal: kes(54_000),
	discount: kes(1_000),
	shipping: kes(30_000),
	tax: kes(0),
	platformFeePercent: 0,
	platformFee: kes(4_000),
	vendorPriceTotal: kes(49_000),
	vendorAmount: kes(79_000),
};
const own: SellerSplit = {
	itemsSubtotal: kes(20_000),
	discount: kes(0),
	shipping: kes(0),
	tax: kes(0),
	platformFeePercent: 0,
	platformFee: kes(0),
	vendorAmount: kes(0),
};
const plain = (html: string) => html.replace(/<[^>]+>/g, "|").replace(/ /g, " ");

describe("the order page", () => {
	it("shows what each vendor is paid and what the shop keeps", () => {
		const text = plain(
			renderToStaticMarkup(
				<SellersCard
					order={{ currency: "KES", sellerSplits: [split, own] } as unknown as Order}
					vendorNames={{ v1: "Print Works" }}
				/>,
			),
		);
		expect(text).toContain("Print Works");
		expect(text).toContain("790.00");
		expect(text).toContain("40.00");
		expect(text).toContain("This shop");
	});

	it("shows nothing for an order with no vendor", () => {
		const html = renderToStaticMarkup(
			<SellersCard order={{ currency: "KES" } as unknown as Order} vendorNames={{}} />,
		);
		expect(html).toBe("");
	});
});

describe("the vendor's new-order email", () => {
	const compose = (row: SellerSplit) =>
		composeVendorOrder({
			vendor: { name: "Print Works" } as Vendor,
			order: { orderNumber: "1001", status: "processing" } as Order,
			items: [],
			split: row,
			siteName: "Shop",
		});

	it("gives the shop's part as an amount, not a percentage, when there is none", () => {
		const { text, html } = compose(split);
		expect(text).toMatch(/Shop's part: -KES\s?40/);
		expect(text).toMatch(/Paid to you: KES\s?790/);
		expect(text).not.toContain("0%");
		expect(html).not.toContain("Platform fee");
	});

	it("still names the percentage when that is all there is", () => {
		const { vendorPriceTotal: _none, ...byPercent } = split;
		expect(compose({ ...byPercent, platformFeePercent: 10 }).text).toContain("Platform fee (10%)");
	});
});

describe("the vendor price field", () => {
	it("is on the products collection, with a widget both entries declare", () => {
		const field = (defineProductsCollection().fields as Array<Record<string, unknown>>).find(
			(f) => f.slug === "vendor_prices",
		);
		expect(field).toMatchObject({ type: "json", widget: "dashcommerce:vendor-price-map" });
		expect(fields["vendor-price-map"]).toBeDefined();
		for (const entry of [dashcommerce(), createPlugin()]) {
			expect(JSON.stringify(entry)).toContain("vendor-price-map");
		}
	});

	it("does not warn about currencies left empty, or offer a sale price", () => {
		const html = renderToStaticMarkup(
			<PriceMapEditor
				forVendor
				value={{ KES: { amount: 49_000 } }}
				enabledCurrencies={["KES", "USD"]}
				defaultCurrency="KES"
				settingsError={null}
			/>,
		);
		expect(html).toContain('aria-label="KES vendor price"');
		expect(html).toContain("Paid by percentage");
		expect(html).not.toContain("compare-at");
		expect(html).not.toContain("have no price");
	});

	it("puts the payment fee on the Multi-vendor tab", () => {
		expect(tabForKey("paymentFeePercent")).toBe("connect");
	});
});
