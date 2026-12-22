import type { PluginContext } from "emdash";
import type { ProductFields } from "../types";
import { normalizeProductFields } from "./normalize";
import { resolvePrice } from "./pricing";

const PAGE = 50;
const MAX_PRODUCTS = 200;

/**
 * Those of `candidates` that at least one published product is priced in, of
 * the first 200. Stops reading once every candidate has a price.
 */
export async function pricedCurrencies(
	ctx: PluginContext,
	candidates: readonly string[],
	counts: (fields: ProductFields) => boolean = () => true,
): Promise<string[]> {
	if (candidates.length <= 1 || !ctx.content?.list) return [...candidates];
	const priced = new Set<string>();
	let cursor: string | undefined;
	for (let seen = 0; seen < MAX_PRODUCTS && priced.size < candidates.length; seen += PAGE) {
		const result = await ctx.content.list("products", {
			limit: PAGE,
			...(cursor ? { cursor } : {}),
		});
		for (const row of result.items) {
			const status = (row as { status?: string }).status;
			if (status !== undefined && status !== "published") continue;
			const fields = normalizeProductFields(row.data as Record<string, unknown>);
			if (!counts(fields)) continue;
			for (const currency of candidates) {
				if (!priced.has(currency) && resolvePrice({ product: fields, variant: null, currency })) {
					priced.add(currency);
				}
			}
		}
		cursor = result.cursor;
		if (!cursor) break;
	}
	return candidates.filter((c) => priced.has(c));
}
