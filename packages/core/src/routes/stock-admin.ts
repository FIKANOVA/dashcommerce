/**
 * Stock admin routes and the public stock read.
 *
 *   GET  /admin/stock          live stock for tracked products and variants
 *   GET  /admin/stock/drafts   list product drafts that only change stock
 *                              fields (left by DashCommerce before live stock)
 *
 * Live stock is core's `stock_levels` (`inventory/stock.ts`). Setting it is
 * core's `admin/stock/set`; the public read is core's `/stock`.
 */

import type { PluginContext, RouteContext } from "emdash";

/** A product as `ctx.content.list` returns it (the shape every supported EmDash version shares). */
interface PluginContentItem {
	id: string;
	data: Record<string, unknown>;
	draftRevisionId?: string | null;
}

/** EmDash 1.6's revision read, missing on older versions (checked at run time). */
type RevisionReader = {
	getRevision?(
		collection: string,
		id: string,
		revisionId: string,
	): Promise<{ data: Record<string, unknown> } | null>;
};
import {
	availableOnHand,
	getStockLevels,
	isTrackedProduct,
	observePublishedQuantity,
	recordStamp,
	stockLevelId,
} from "../inventory/stock";
import { normalizeProductFields } from "../products/normalize";
import { listVariantsForProduct } from "../products/variants";

/** EmDash's `Role.ADMIN`. Plugin routes see the caller's role as a number. */
const EMDASH_ADMIN_ROLE = 50;
/** Most products one listing scans, like the low-stock widget always has. */
const PRODUCT_SCAN_LIMIT = 200;
/**
 * Product fields DashCommerce used to write. A draft that differs from the
 * live row only in these was left by a stock write, not by the merchant.
 */
export const STOCK_ONLY_FIELDS: readonly string[] = ["stock_quantity", "below_threshold_at"];

function json(body: unknown, status = 200): Response {
	return new Response(JSON.stringify(body), {
		status,
		headers: { "Content-Type": "application/json" },
	});
}

function fail(message: string, status: number): Response {
	return json({ error: { code: "STOCK", message } }, status);
}

function getCtx(routeCtx: RouteContext, ctx?: PluginContext): PluginContext {
	return (ctx ?? (routeCtx as unknown as PluginContext)) as PluginContext;
}

function isAdmin(routeCtx: RouteContext): boolean {
	const role = routeCtx.user?.role;
	return typeof role === "number" && role >= EMDASH_ADMIN_ROLE;
}

async function listProducts(ctx: PluginContext): Promise<PluginContentItem[]> {
	if (!ctx.content?.list) return [];
	return (await ctx.content.list("products", { limit: PRODUCT_SCAN_LIMIT })).items as unknown as PluginContentItem[];
}

export interface StockRow {
	productId: string;
	variantId?: string;
	title: string;
	/** Live stock. */
	onHand: number;
	/** The merchant's number: the product's stock_quantity, or the variant's. */
	merchantQuantity: number;
	/** When the merchant's number was last taken as the count. */
	baselineAt: string | null;
	lowStockThreshold: number | null;
}

/** Live stock for every tracked product and variant (first 200 products). */
export async function listStockRows(ctx: PluginContext): Promise<StockRow[]> {
	const rows: StockRow[] = [];
	for (const item of await listProducts(ctx)) {
		const fields = normalizeProductFields(item.data as Record<string, unknown>);
		if (!isTrackedProduct(fields)) continue;
		const stamp = recordStamp(item);
		const variants = (await listVariantsForProduct(ctx, item.id)).items.filter(
			(v) => v.stockQuantity !== null,
		);
		const targets: Array<{ variantId?: string; title: string; quantity: number; stamp?: string; threshold: number | null }> = [];
		if (fields.stockQuantity !== null) {
			targets.push({
				title: fields.title,
				quantity: fields.stockQuantity,
				...(stamp ? { stamp } : {}),
				threshold: fields.lowStockThreshold,
			});
		}
		for (const v of variants) {
			targets.push({
				variantId: v.id,
				title: `${fields.title} (${Object.values(v.attributes).join(", ") || v.sku})`,
				quantity: v.stockQuantity as number,
				...(v.updatedAt ? { stamp: v.updatedAt } : {}),
				threshold: null,
			});
		}
		for (const t of targets) {
			await observePublishedQuantity(ctx, item.id, {
				contentQuantity: t.quantity,
				...(t.variantId ? { variantId: t.variantId } : {}),
				...(t.stamp ? { baselineAt: t.stamp } : {}),
			});
		}
		const levels = await getStockLevels(
			ctx,
			targets.map((t) => stockLevelId(item.id, t.variantId)),
		);
		for (const t of targets) {
			const level = levels.get(stockLevelId(item.id, t.variantId));
			rows.push({
				productId: item.id,
				...(t.variantId ? { variantId: t.variantId } : {}),
				title: t.title,
				onHand: availableOnHand(t.quantity, level) ?? t.quantity,
				merchantQuantity: t.quantity,
				baselineAt: level?.baselineAt ?? null,
				lowStockThreshold: t.threshold,
			});
		}
	}
	return rows;
}

/**
 * Products below their low-stock threshold, and any product or variant
 * below zero (oversold: two orders for the last unit paid at once).
 */
export async function lowStockRows(ctx: PluginContext): Promise<StockRow[]> {
	return (await listStockRows(ctx)).filter(
		(r) => r.onHand < 0 || (r.lowStockThreshold !== null && r.onHand < r.lowStockThreshold),
	);
}

export interface StockDraft {
	productId: string;
	title: string;
	/**
	 * `stock-only`: the draft only changes stock fields; discarding it loses
	 * nothing. `mixed`: it also holds the merchant's own edits; set the stock
	 * field back to the live number before publishing. `unchecked`: the draft
	 * couldn't be read (EmDash older than 1.6).
	 */
	kind: "stock-only" | "mixed" | "unchecked";
	/** The stock number in the draft, when it could be read. */
	draftStock?: unknown;
	liveStock?: unknown;
}

function sameValue(a: unknown, b: unknown): boolean {
	return JSON.stringify(a ?? null) === JSON.stringify(b ?? null);
}

/** Compare a draft with the live row: which fields differ. */
export function changedFields(
	live: Record<string, unknown>,
	draft: Record<string, unknown>,
): string[] {
	const keys = new Set([...Object.keys(live), ...Object.keys(draft)]);
	return [...keys].filter((k) => !k.startsWith("_") && !sameValue(live[k], draft[k]));
}

/**
 * Dry run of the clean-up: products with a pending draft that touches stock
 * fields. EmDash's plugin API can't discard a draft, so the merchant does
 * that in the product editor ("Discard changes").
 */
export async function findStockDrafts(ctx: PluginContext): Promise<StockDraft[]> {
	const out: StockDraft[] = [];
	const content = ctx.content as (typeof ctx.content & RevisionReader) | undefined;
	const getRevision = content?.getRevision?.bind(content);
	for (const item of await listProducts(ctx)) {
		const draftId = (item as { draftRevisionId?: string | null }).draftRevisionId;
		if (!draftId) continue;
		const title = normalizeProductFields(item.data as Record<string, unknown>).title;
		if (!getRevision) {
			out.push({ productId: item.id, title, kind: "unchecked" });
			continue;
		}
		const draft = await getRevision("products", item.id, draftId);
		if (!draft) continue;
		const live = item.data as Record<string, unknown>;
		const changed = changedFields(live, draft.data);
		const stockChanged = changed.filter((k) => STOCK_ONLY_FIELDS.includes(k));
		if (stockChanged.length === 0) continue;
		out.push({
			productId: item.id,
			title,
			kind: changed.length === stockChanged.length ? "stock-only" : "mixed",
			draftStock: draft.data.stock_quantity ?? null,
			liveStock: live.stock_quantity ?? null,
		});
	}
	return out;
}

export const stockAdminRoutes = {
	"admin/stock": {
		handler: async (routeCtx: RouteContext, _c?: PluginContext) => {
			if (!isAdmin(routeCtx)) return fail("Only an admin can view stock.", 403);
			return json({ items: await listStockRows(getCtx(routeCtx, _c)) });
		},
	},
	"admin/stock/drafts": {
		handler: async (routeCtx: RouteContext, _c?: PluginContext) => {
			if (!isAdmin(routeCtx)) return fail("Only an admin can check stock drafts.", 403);
			const ctx = getCtx(routeCtx, _c);
			const drafts = await findStockDrafts(ctx);
			return json({
				drafts,
				count: drafts.length,
				canCheckDrafts: typeof (ctx.content as RevisionReader | undefined)?.getRevision === "function",
			});
		},
	},
};
