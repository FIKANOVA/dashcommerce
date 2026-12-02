/**
 * Shipping options at checkout are announced by their label and price, not
 * by the shipping method's internal id.
 */

import { describe, expect, it } from "bun:test";
import { readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { renderToStaticMarkup } from "react-dom/server";
import { ShippingOptions } from "../src/astro/islands/CheckoutSidebarIsland";
import { shippingOptionName } from "../src/astro/shipping-option-name";

describe("shipping option names", () => {
	it("joins the label, the delivery time and the price", () => {
		expect(shippingOptionName("TEST Delivery (rest of Kenya)", "KES 500.00")).toBe(
			"TEST Delivery (rest of Kenya), KES 500.00",
		);
		expect(shippingOptionName("Courier", "Free", "2–4 business days")).toBe(
			"Courier, 2–4 business days, Free",
		);
	});

	it("the checkout sidebar names each radio by its option", () => {
		const html = renderToStaticMarkup(
			<ShippingOptions
				methods={[
					{
						methodId: "f37f8219c10a0b7de7a175ee74c9b972",
						label: "TEST Delivery (rest of Kenya)",
						amount: { amount: 50_000, currency: "KES" },
					},
				]}
				selectedId={undefined}
				onPick={() => undefined}
				disabled={false}
				locale="en-US"
			/>,
		);
		expect(html).toContain('aria-label="TEST Delivery (rest of Kenya), KES 500.00"');
	});

	it("the hosted checkout form names each radio the same way", () => {
		const form = readFileSync(
			fileURLToPath(new URL("../src/astro/components/HostedCheckoutForm.astro", import.meta.url)),
			"utf8",
		);
		expect(form).toContain('import { shippingOptionName } from "../shipping-option-name";');
		expect(form).toContain(
			'radio.setAttribute("aria-label", shippingOptionName(opt.label, price.textContent, estimate));',
		);
	});
});
