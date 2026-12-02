/**
 * An order on hold says why: a second payment for a checkout already paid
 * (linking to the order paid first, by its number), or a payment that
 * doesn't match the order.
 */

import { describe, expect, it } from "bun:test";
import type { PluginContext, RouteContext } from "emdash";
import { renderToStaticMarkup } from "react-dom/server";
import { HoldNotice } from "../src/admin/pages/OrderDetailPage";
import { adminApiRoutes } from "../src/routes/admin-api";
import { ADMIN_USER, makeRouteContext } from "./helpers/route-harness";

async function orderDetail(ctx: PluginContext, id: string) {
	const routeCtx = {
		...ctx,
		request: new Request(`http://test/admin/orders/item?id=${id}`, { method: "GET" }),
		user: ADMIN_USER,
	} as unknown as RouteContext;
	const res = (await adminApiRoutes["admin/orders/item"].handler(routeCtx, ctx)) as Response;
	return (await res.json()) as Record<string, unknown>;
}

describe("order on hold: duplicate payment", () => {
	it("the order detail names the order paid first by its number", async () => {
		const { ctx, getCol } = makeRouteContext({});
		getCol("orders").set("ord_first", { orderNumber: "1018", status: "processing" });
		getCol("orders").set("ord_second", {
			orderNumber: "1019",
			status: "on-hold",
			metadata: { orderDraftId: "d2", duplicateOfOrderId: "ord_first" },
		});
		const body = await orderDetail(ctx, "ord_second");
		expect(body.duplicateOf).toEqual({ id: "ord_first", orderNumber: "1018" });
		expect((await orderDetail(ctx, "ord_first")).duplicateOf).toBeUndefined();
	});

	it("says what to do and links to the other order", () => {
		const html = renderToStaticMarkup(
			<HoldNotice
				order={{ status: "on-hold", metadata: { duplicateOfOrderId: "ord_first" } }}
				duplicateOf={{ id: "ord_first", orderNumber: "1018" }}
			/>,
		);
		expect(html).toContain("Duplicate payment of order");
		expect(html).toContain('<a href="#/orders/ord_first">1018</a>');
		expect(html).toContain("refund this order or cancel it to put the stock back");
	});

	it("still links when the other order's number can't be found", () => {
		const html = renderToStaticMarkup(
			<HoldNotice order={{ status: "on-hold", metadata: { duplicateOfOrderId: "ord_gone" } }} />,
		);
		expect(html).toContain('<a href="#/orders/ord_gone">paid earlier</a>');
	});

	it("says nothing once the order is no longer on hold", () => {
		const html = renderToStaticMarkup(
			<HoldNotice
				order={{ status: "cancelled", metadata: { duplicateOfOrderId: "ord_first" } }}
				duplicateOf={{ id: "ord_first", orderNumber: "1018" }}
			/>,
		);
		expect(html).toBe("");
	});
});

describe("order on hold: payment doesn't match", () => {
	it("shows the expected and received amounts", () => {
		const html = renderToStaticMarkup(
			<HoldNotice
				order={{
					status: "on-hold",
					metadata: {
						paymentAmountMismatch: true,
						paymentCurrencyMismatch: false,
						expectedAmount: 160_000,
						receivedAmount: 150_000,
						expectedCurrency: "KES",
						receivedCurrency: "KES",
					},
				}}
			/>,
		);
		expect(html).toContain("Payment doesn&#x27;t match the order");
		expect(html).toContain("Expected KES 1,600.00, received KES 1,500.00.");
	});

	it("says nothing for an order held by hand", () => {
		expect(renderToStaticMarkup(<HoldNotice order={{ status: "on-hold", metadata: {} }} />)).toBe("");
	});
});
