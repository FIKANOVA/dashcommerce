import { describe, expect, it } from "bun:test";
import type { PluginContext, RouteContext } from "emdash";
import { decrementForOrderItem } from "../src/inventory/decrement";
import { money } from "../src/money";
import { lowStockRows, stockRoutes } from "../src/routes/stock-admin";
import { ADMIN_USER, EDITOR_USER, makeRouteContext } from "./helpers/route-harness";

async function call(
	ctx: PluginContext,
	route: keyof typeof stockRoutes,
	opts: { user?: unknown; query?: string; input?: unknown } = {},
) {
	const routeCtx = {
		...ctx,
		request: new Request(`http://test/${route}${opts.query ?? ""}`),
		input: opts.input,
		user: opts.user,
	} as unknown as RouteContext;
	const res = (await stockRoutes[route].handler(routeCtx, ctx)) as Response;
	return { status: res.status, headers: res.headers, body: (await res.json()) as Record<string, unknown> };
}

const mugSale = (orderId: string, quantity: number) => ({
	id: `oi_${orderId}`,
	orderId,
	productId: "prod_mug",
	sku: "MUG",
	name: "Club mug",
	quantity,
	unitPrice: money("KES", 80000),
	lineSubtotal: money("KES", 80000 * quantity),
	discountAmount: money("KES", 0),
	taxAmount: money("KES", 0),
	total: money("KES", 80000 * quantity),
	isDigital: false,
});

describe("stock routes", () => {
	it("only an admin can view stock", async () => {
		const { ctx } = makeRouteContext({});
		const editor = await call(ctx, "admin/stock", { user: EDITOR_USER });
		expect(editor.status).toBe(403);
		expect(JSON.stringify(editor.body)).toContain("Only an admin can view stock.");
		expect((await call(ctx, "admin/stock")).status).toBe(403);
		const admin = await call(ctx, "admin/stock", { user: ADMIN_USER });
		expect(admin.status).toBe(200);
		expect(admin.body.items).toEqual([expect.objectContaining({ productId: "prod_mug", onHand: 5 })]);
	});

	it("the public stock read may be cached briefly", async () => {
		const { ctx } = makeRouteContext({});
		const res = await call(ctx, "stock", { query: "?ids=prod_mug" });
		expect(res.status).toBe(200);
		expect(res.headers.get("Cache-Control")).toBe("public, max-age=15");
		expect(res.body.items).toEqual({ prod_mug: { inStock: true, available: 5 } });
	});

	it("stock below zero shows as an alert", async () => {
		const { ctx } = makeRouteContext({});
		// Two orders for the last units paid at once both pass the check.
		await Promise.all([decrementForOrderItem(ctx, mugSale("o1", 3)), decrementForOrderItem(ctx, mugSale("o2", 3))]);
		const rows = await lowStockRows(ctx);
		expect(rows).toEqual([expect.objectContaining({ productId: "prod_mug", onHand: -1 })]);
	});
});
