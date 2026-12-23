/** Everything in the shop that a sheet's rows are checked against. */

import type { PluginContext } from "emdash";
import { normalizeProductFields } from "../products/normalize";
import type { ProductFields, ProductVariant } from "../types";
import type { SourceRow } from "./columns";

const PRODUCTS = "products";
export const CATEGORIES = "product_category";
/** Reads sent at the same time. */
const AT_ONCE = 10;

/** A media library item, as EmDash shows it to plugins. */
export interface Picture {
	id: string;
	filename: string;
	mimeType: string;
	width?: number | null;
	height?: number | null;
	alt?: string | null;
}

interface Term {
	id: string;
	slug: string;
	label: string;
	translationGroup: string | null;
}

/**
 * EmDash calls the import needs. They arrived in EmDash 1.1; DashCommerce
 * still runs on 0.37, whose types lack them.
 */
interface ImportHost {
	content: {
		list(
			collection: string,
			options: { limit: number; cursor?: string },
		): Promise<{ items: StoredItem[]; cursor?: string; hasMore: boolean }>;
		getRevision?(
			collection: string,
			id: string,
			revisionId: string,
		): Promise<{ data: Record<string, unknown> } | null>;
		create(collection: string, data: Record<string, unknown>): Promise<{ id: string }>;
		update(collection: string, id: string, data: Record<string, unknown>): Promise<unknown>;
	};
	media: {
		list(options: { limit: number; cursor?: string; mimeType: string }): Promise<{
			items: Picture[];
			cursor?: string;
			hasMore: boolean;
		}>;
	};
	taxonomies: {
		getTerms(taxonomy: string): Promise<Term[]>;
		getEntryTerms(
			collection: string,
			id: string,
			options: { taxonomy: string },
		): Promise<Array<{ id: string }>>;
		addEntryTerms(
			collection: string,
			id: string,
			taxonomy: string,
			termIds: string[],
		): Promise<unknown>;
	};
}

interface StoredItem {
	id: string;
	status: string;
	updatedAt: string;
	data: Record<string, unknown>;
	draftRevisionId?: string | null;
}

/** EmDash's side of the import, or null when this EmDash is too old for it. */
export function importHost(ctx: PluginContext): ImportHost | null {
	const host = ctx as unknown as Partial<ImportHost>;
	const ready =
		typeof host.taxonomies?.addEntryTerms === "function" &&
		typeof host.content?.getRevision === "function" &&
		typeof host.content.create === "function" &&
		typeof host.media?.list === "function";
	return ready ? (host as ImportHost) : null;
}

/** A product with the changes that wait to be published already in it. */
export interface CatalogueProduct {
	id: string;
	published: boolean;
	updatedAt: string;
	data: Record<string, unknown>;
	fields: ProductFields;
	hasOptions: boolean;
	/** Category ids. Only read for a row that names a category. */
	categoryIds: Set<string>;
}

export interface Catalogue {
	/** By {@link plainSku}. More than one is the shop's mistake to fix. */
	products: Map<string, CatalogueProduct[]>;
	optionSkus: Set<string>;
	/** Categories a name or slug could mean. */
	categories(name: string): Term[];
	/** Pictures by lower-case file name. */
	pictures: Map<string, Picture[]>;
}

/** SKUs match whatever their case, so "card-1" never becomes a second "CARD-1". */
export const plainSku = (sku: string) => sku.trim().toLowerCase();

function addTo<T>(map: Map<string, T[]>, key: string, value: T): void {
	map.set(key, [...(map.get(key) ?? []), value]);
}

async function readAll<T>(
	list: (cursor?: string) => Promise<{ items: T[]; cursor?: string; hasMore: boolean }>,
): Promise<T[]> {
	const all: T[] = [];
	let cursor: string | undefined;
	do {
		const page = await list(cursor);
		all.push(...page.items);
		cursor = page.hasMore ? page.cursor : undefined;
	} while (cursor);
	return all;
}

async function inTurns<T>(items: T[], run: (item: T) => Promise<void>): Promise<void> {
	for (let at = 0; at < items.length; at += AT_ONCE) {
		await Promise.all(items.slice(at, at + AT_ONCE).map(run));
	}
}

export async function loadCatalogue(
	ctx: PluginContext,
	host: ImportHost,
	rows: SourceRow[],
): Promise<Catalogue> {
	const wantsCategory = new Set(
		rows.filter((row) => row.cells.category).map((row) => plainSku(row.cells.sku ?? "")),
	);
	const wantsPicture = rows.some((row) => row.cells.picture);
	const variantStore = (
		ctx.storage as unknown as {
			product_variants: {
				query(options: { limit: number; cursor?: string }): Promise<{
					items: Array<{ id: string; data: unknown }>;
					cursor?: string;
					hasMore: boolean;
				}>;
			};
		}
	).product_variants;

	const [items, variants, terms, media] = await Promise.all([
		readAll((cursor) => host.content.list(PRODUCTS, { limit: 100, ...(cursor ? { cursor } : {}) })),
		readAll((cursor) => variantStore.query({ limit: 1000, ...(cursor ? { cursor } : {}) })),
		wantsCategory.size > 0 ? host.taxonomies.getTerms(CATEGORIES) : [],
		wantsPicture
			? readAll((cursor) =>
					host.media.list({ limit: 100, mimeType: "image/", ...(cursor ? { cursor } : {}) }),
				)
			: [],
	]);

	const options = variants.map((variant) => variant.data as ProductVariant);
	const withOptions = new Set(options.map((option) => option.productId));
	const products = new Map<string, CatalogueProduct[]>();
	const loaded: CatalogueProduct[] = [];
	await inTurns(items, async (item) => {
		const waiting = item.draftRevisionId
			? await host.content.getRevision?.(PRODUCTS, item.id, item.draftRevisionId)
			: null;
		const data = { ...item.data, ...waiting?.data };
		const fields = normalizeProductFields(data);
		loaded.push({
			id: item.id,
			published: item.status === "published",
			updatedAt: item.updatedAt,
			data,
			fields,
			hasOptions: fields.type === "variable" || withOptions.has(item.id),
			categoryIds: new Set(),
		});
	});
	for (const product of loaded) {
		if (product.fields.sku) addTo(products, plainSku(product.fields.sku), product);
	}
	await inTurns(
		[...wantsCategory].flatMap((sku) => products.get(sku) ?? []),
		async (product) => {
			const found = await host.taxonomies.getEntryTerms(PRODUCTS, product.id, {
				taxonomy: CATEGORIES,
			});
			for (const term of found) product.categoryIds.add(term.id);
		},
	);

	const pictures = new Map<string, Picture[]>();
	for (const item of media) addTo(pictures, item.filename.toLowerCase(), item);

	return {
		products,
		optionSkus: new Set(options.map((option) => plainSku(option.sku ?? ""))),
		categories(name) {
			const wanted = name.toLowerCase();
			const bySlug = terms.filter((term) => term.slug.toLowerCase() === wanted);
			const found =
				bySlug.length > 0 ? bySlug : terms.filter((term) => term.label.toLowerCase() === wanted);
			// The same category in several languages is one category.
			return [...new Map(found.map((term) => [term.translationGroup ?? term.id, term])).values()];
		},
		pictures,
	};
}
