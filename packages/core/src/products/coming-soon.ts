/**
 * Products announced before they go on sale.
 *
 * `coming_soon` is an optional boolean the merchant's `products` collection
 * may have (the starter's does). Hiding Add to cart is only the storefront's
 * half: the cart, checkout and counter ask here, so nothing that skips the
 * page can buy the product either.
 */

import type { PluginContext } from "emdash";
import type { ProductFields } from "../types";
import { normalizeProductFields } from "./normalize";

/** What a shopper is told. */
export const COMING_SOON = {
	code: "coming_soon",
	error: "This product is coming soon and isn't on sale yet.",
} as const;

/**
 * Whether the product isn't on sale yet. A grouped product is sold as one
 * line, so it waits for all of its children. A child that can't be found
 * doesn't hold it back.
 */
export async function isComingSoon(ctx: PluginContext, product: ProductFields): Promise<boolean> {
	if (product.comingSoon) return true;
	// Hand-written JSON, so not always the array of ids it should be.
	const children: unknown = product.childProductIds;
	const content = ctx.content;
	if (product.type !== "grouped" || !Array.isArray(children) || !content) return false;

	const ids = children.filter((id): id is string => typeof id === "string" && id !== "");
	const found = await Promise.all(ids.map((id) => content.get("products", id)));
	const slugs = new Set(ids.filter((_, i) => !found[i]));
	if (slugs.size > 0) {
		// `get` takes ids only, and the demo catalogue lists children by slug.
		const { items } = await content.list("products", { limit: 200 });
		found.push(...items.filter((row) => row.slug && slugs.has(row.slug)));
	}
	return found.some((child) => child && normalizeProductFields(child.data).comingSoon);
}
