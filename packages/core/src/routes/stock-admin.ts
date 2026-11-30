/**
 * Stock admin routes and the public stock read.
 *
 *   GET  /admin/stock          live stock for tracked products and variants
 *   POST /admin/stock/set      { productId, variantId?, quantity } set live stock
 *   GET  /admin/stock/drafts   list product drafts that only change stock
 *                              fields (left by DashCommerce before live stock)
 *   GET  /stock?ids=a,b        public: what shoppers may buy, for storefront
 *                              badges and quantity limits
 *
 * Live stock is DashCommerce's own (`inventory/stock.ts`).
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
	buyableQuantity,
	readStock,
	readStockDetail,
	setStock,
	stockTarget,
} from "../inventory/stock";
import { normalizeProductFields } from "../products/normalize";
import { getVariant, listVariantsForProduct } from "../products/variants";
import type { ProductFields } from "../types";

/** EmDash's `Role.ADMIN`. Plugin routes see the caller's role as a number. */
const EMDASH_ADMIN_ROLE = 50;
/** Most products one listing scans, like the low-stock widget always has. */
const PRODUCT_SCAN_LIMIT = 200;
/** Most ids one public stock read accepts. */
const PUBLIC_IDS_LIMIT = 24;
/** Highest stock number accepted from the admin. */
const MAX_STOCK = 1_000_000_000;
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
		const variants = (await listVariantsForProduct(ctx, item.id)).items;
		const targets = [
			stockTarget(item.id, fields),
			...variants.map((v) => stockTarget(item.id, fields, v)),
		];
		for (const target of targets) {
			const reading = await readStockDetail(ctx, target);
			if (reading === null || target.merchantQuantity === null) continue;
			const variant = variants.find((v) => v.id === target.variantId);
			rows.push({
				productId: item.id,
				...(target.variantId ? { variantId: target.variantId } : {}),
				title: variant
					? `${fields.title} (${Object.values(variant.attributes).join(", ") || variant.sku})`
					: fields.title,
				onHand: reading.onHand,
				merchantQuantity: target.merchantQuantity,
				baselineAt: reading.record.resetAt ?? reading.record.baselineAt,
				lowStockThreshold: variant ? null : fields.lowStockThreshold,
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

interface SetBody {
	productId?: unknown;
	variantId?: unknown;
	quantity?: unknown;
}

async function setStockRoute(routeCtx: RouteContext, ctx: PluginContext): Promise<Response> {
	if (!isAdmin(routeCtx)) return fail("Only an admin can set stock.", 403);
	const body = (routeCtx.input ?? {}) as SetBody;
	const productId = typeof body.productId === "string" ? body.productId.trim() : "";
	const variantId =
		typeof body.variantId === "string" && body.variantId.trim() !== ""
			? body.variantId.trim()
			: undefined;
	const quantity = body.quantity;
	if (!productId) return fail("Choose a product.", 400);
	if (typeof quantity !== "number" || !Number.isInteger(quantity) || quantity < 0 || quantity > MAX_STOCK) {
		return fail("Stock must be a whole number, 0 or more.", 400);
	}
	const record = ctx.content ? await ctx.content.get("products", productId) : null;
	if (!record) return fail("Product not found.", 404);
	const fields: ProductFields = normalizeProductFields(record.data as Record<string, unknown>);
	const variant = variantId ? await getVariant(ctx, variantId) : null;
	if (variantId && (!variant || variant.productId !== record.id)) {
		return fail("That variant isn't part of this product.", 404);
	}
	const onHand = await setStock(ctx, stockTarget(record.id, fields, variant), quantity, {
		...(routeCtx.user?.id ? { userId: routeCtx.user.id } : {}),
	});
	if (onHand === null) {
		return fail("This product doesn't track stock. Turn on Manage stock first.", 409);
	}
	return json({ ok: true, onHand });
}

/** Public: what shoppers may buy of each product (and its variants). */
async function publicStock(routeCtx: RouteContext, ctx: PluginContext): Promise<Response> {
	const raw = new URL(routeCtx.request.url).searchParams.get("ids") ?? "";
	const ids = [...new Set(raw.split(",").map((s) => s.trim()).filter(Boolean))].slice(
		0,
		PUBLIC_IDS_LIMIT,
	);
	const items: Record<
		string,
		{ inStock: boolean; available: number | null; variants?: Record<string, { inStock: boolean; available: number | null }> }
	> = {};
	for (const id of ids) {
		if (!/^[A-Za-z0-9_-]{1,64}$/.test(id)) continue;
		const record = ctx.content ? await ctx.content.get("products", id) : null;
		if (!record || record.status !== "published") continue;
		const fields = normalizeProductFields(record.data as Record<string, unknown>);
		const available = buyableQuantity(fields, await readStock(ctx, stockTarget(record.id, fields)));
		const variants: Record<string, { inStock: boolean; available: number | null }> = {};
		for (const v of (await listVariantsForProduct(ctx, record.id, { activeOnly: true })).items) {
			const va = buyableQuantity(fields, await readStock(ctx, stockTarget(record.id, fields, v)));
			variants[v.id] = { inStock: va === null || va > 0, available: va };
		}
		items[id] = {
			inStock: available === null || available > 0,
			available,
			...(Object.keys(variants).length > 0 ? { variants } : {}),
		};
	}
	// Shoppers' browsers and caches may reuse this briefly; checkout and the
	// cart check stock again on the server.
	return new Response(JSON.stringify({ items }), {
		status: 200,
		headers: { "Content-Type": "application/json", "Cache-Control": "public, max-age=15" },
	});
}

export const stockRoutes = {
	"admin/stock": {
		handler: async (routeCtx: RouteContext, _c?: PluginContext) => {
			if (!isAdmin(routeCtx)) return fail("Only an admin can view stock.", 403);
			return json({ items: await listStockRows(getCtx(routeCtx, _c)) });
		},
	},
	"admin/stock/set": {
		handler: async (routeCtx: RouteContext, _c?: PluginContext) => {
			return setStockRoute(routeCtx, getCtx(routeCtx, _c));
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
	stock: {
		public: true,
		handler: async (routeCtx: RouteContext, _c?: PluginContext) => {
			return publicStock(routeCtx, getCtx(routeCtx, _c));
		},
	},
};
