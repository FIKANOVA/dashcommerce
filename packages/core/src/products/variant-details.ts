/** Which variant was picked, in words: its options (size, colour) and SKU. */

import type { PluginContext } from "emdash";
import type { CartLineItem, ProductVariant } from "../types";
import { getVariant } from "./variants";

type VariantDetails = Pick<CartLineItem, "sku" | "attributes">;

/** The variant's options and SKU as they go on a line. No `attributes` when it has none. */
export function variantDetails(variant: ProductVariant | null): VariantDetails {
	if (!variant) return {};
	return {
		...(variant.sku ? { sku: variant.sku } : {}),
		...(Object.keys(variant.attributes ?? {}).length > 0 ? { attributes: variant.attributes } : {}),
	};
}

/**
 * The same from a variant's id. Empty when the variant is gone or can't be
 * read: a missing size must not stop a cart loading, an email going out or a
 * paid order being made.
 */
export async function readVariantDetails(
	ctx: PluginContext,
	variantId: string,
): Promise<VariantDetails> {
	try {
		return variantDetails(await getVariant(ctx, variantId));
	} catch (err) {
		ctx.log.warn("Couldn't read a variant's options", {
			variantId,
			error: err instanceof Error ? err.message : String(err),
		});
		return {};
	}
}

/** The lines, with options and SKU filled in on any saved before lines recorded them. */
export async function withVariantDetails(
	ctx: PluginContext,
	lines: CartLineItem[],
): Promise<CartLineItem[]> {
	const lacksDetails = (line: CartLineItem) => line.variantId && line.sku === undefined;
	if (!lines.some(lacksDetails)) return lines;
	return Promise.all(
		lines.map(async (line) =>
			line.variantId && lacksDetails(line)
				? { ...line, ...(await readVariantDetails(ctx, line.variantId)) }
				: line,
		),
	);
}
