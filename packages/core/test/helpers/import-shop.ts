/**
 * A shop for the import tests. Products behave as EmDash keeps them: a new one
 * is a draft, and a change to any product waits as a draft revision, so the
 * stored row (what shoppers see) stays as it was.
 */
import type { PluginContext, RouteContext } from "emdash";
import { ROUTES } from "../../src/sandbox-entry";
import type { ProductVariant, Vendor } from "../../src/types";
import { makeRouteContext } from "./route-harness";

type Data = Record<string, unknown>;
export interface ShopProduct {
	id: string;
	status: string;
	data: Data;
	updatedAt: string;
	draftRevisionId: string | null;
}

export const ADMIN = { id: "u_admin", email: "admin@example.com", role: 50 };
export const EDITOR = { id: "u_editor", email: "editor@example.com", role: 40 };

export function importShop() {
	const h = makeRouteContext({
		"settings:defaultCurrency": "KES",
		"settings:enabledCurrencies": ["KES", "USD"],
	});
	const products = new Map<string, ShopProduct>();
	const revisions = new Map<string, Data>();
	const entryTerms = new Map<string, Set<string>>();
	const writes: string[] = [];
	const failures = { create: "", addTerms: "" };
	let clock = 0;
	const now = () => new Date(Date.UTC(2026, 0, 1, 0, 0, ++clock)).toISOString();

	const terms = [
		{ id: "t_cards", slug: "business-cards", label: "Business cards" },
		{ id: "t_bags", slug: "bags", label: "Bags" },
		{ id: "t_gifts1", slug: "gifts", label: "Gift ideas" },
		{ id: "t_gifts2", slug: "gifts-2", label: "Gift ideas" },
	].map((term) => ({ ...term, taxonomy: "product_category", locale: "en", translationGroup: null }));
	const media = [
		{ id: "m_card", filename: "cards.webp", width: 800, height: 600 },
		{ id: "m_twin1", filename: "twin.webp" },
		{ id: "m_twin2", filename: "twin.webp" },
	].map((item) => ({
		...item,
		mimeType: "image/webp",
		// For signed-in people only: EmDash gives plugins no address shoppers can use.
		url: `/_emdash/api/media/asset/${item.id}/${item.filename}`,
	}));

	const page = <T>(all: T[], options: { limit?: number; cursor?: string } = {}) => {
		const from = Number(options.cursor ?? 0);
		const to = from + Math.min(options.limit ?? 50, 100);
		return { items: all.slice(from, to), cursor: String(to), hasMore: to < all.length };
	};

	Object.assign(h.ctx, {
		content: {
			async get(_collection: string, id: string) {
				return products.get(id) ?? null;
			},
			async list(_collection: string, options?: { limit?: number; cursor?: string }) {
				return page([...products.values()], options);
			},
			async getRevision(_collection: string, _id: string, revisionId: string) {
				const data = revisions.get(revisionId);
				return data ? { id: revisionId, data } : null;
			},
			async create(_collection: string, data: Data) {
				if (failures.create) throw new Error(failures.create);
				const id = `p_${products.size + 1}`;
				writes.push(`create ${data.sku}`);
				products.set(id, { id, status: "draft", data, updatedAt: now(), draftRevisionId: null });
				return products.get(id);
			},
			async update(_collection: string, id: string, data: Data) {
				const product = products.get(id);
				if (!product) throw new Error("Content not found");
				writes.push(`update ${id}`);
				const waiting = product.draftRevisionId ? revisions.get(product.draftRevisionId) : undefined;
				const revisionId = `r_${revisions.size + 1}`;
				revisions.set(revisionId, { ...product.data, ...waiting, ...data });
				products.set(id, { ...product, draftRevisionId: revisionId, updatedAt: now() });
				return products.get(id);
			},
		},
		taxonomies: {
			async getTerms(taxonomy: string) {
				return terms.filter((term) => term.taxonomy === taxonomy);
			},
			async getEntryTerms(_collection: string, id: string) {
				return terms.filter((term) => entryTerms.get(id)?.has(term.id));
			},
			async addEntryTerms(_collection: string, id: string, _taxonomy: string, termIds: string[]) {
				if (failures.addTerms) throw new Error(failures.addTerms);
				writes.push(`category ${id}`);
				entryTerms.set(id, new Set([...(entryTerms.get(id) ?? []), ...termIds]));
				return [];
			},
		},
		media: {
			async list(options?: { limit?: number; cursor?: string }) {
				return page(media, options);
			},
		},
	});

	for (const id of ["v1", "v2"]) {
		h.getCol("vendors").set(id, { id, name: `Vendor ${id}`, email: `${id}@example.com` } as Partial<Vendor> as Data);
	}

	return {
		...h,
		products,
		entryTerms,
		writes,
		failures,
		/** Put a product in the shop, as if someone had made it by hand. */
		add(id: string, data: Data, status = "published") {
			const full = { title: `Product ${id}`, type: "simple", sku: id, stock_status: "instock", ...data };
			products.set(id, { id, status, data: full, updatedAt: now(), draftRevisionId: null });
		},
		addVariant(id: string, variant: Partial<ProductVariant>) {
			h.getCol("product_variants").set(id, { id, ...variant } as Data);
		},
		/** A product with any waiting changes applied: what publishing would show. */
		pending(id: string): Data {
			const product = products.get(id);
			if (!product) throw new Error(`no product ${id}`);
			return { ...product.data, ...revisions.get(product.draftRevisionId ?? "") };
		},
		bySku(sku: string) {
			return [...products.values()].filter((product) => product.data.sku === sku);
		},
		async call(
			name: string,
			options: { input?: unknown; query?: Record<string, string>; user?: unknown } = {},
		): Promise<{ status: number; body: Record<string, unknown> }> {
			const route = ROUTES[name];
			if (!route) throw new Error(`no route ${name}`);
			const url = new URL(`https://shop.example/_emdash/api/plugins/dashcommerce/${name}`);
			for (const [key, value] of Object.entries(options.query ?? {})) url.searchParams.set(key, value);
			const routeCtx = Object.assign(Object.create(h.ctx as object), {
				request: new Request(url, { method: options.input === undefined ? "GET" : "POST" }),
				input: options.input,
				user: "user" in options ? options.user : ADMIN,
			}) as RouteContext;
			const response = (await route.handler(
				routeCtx,
				routeCtx as unknown as PluginContext,
			)) as Response;
			return { status: response.status, body: (await response.json()) as Record<string, unknown> };
		},
	};
}
