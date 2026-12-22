/**
 * Optional per-product design and detail fields (Content → Products).
 * The seed adds them on top of core's product schema; every one may be
 * missing, on stores seeded before they existed, so parsing never throws.
 *
 * The product page puts the resolved values on `.pdp` as `pdp-l-<layout>`
 * and `pdp-tone-<tone>` so skins can style them
 * (docs/specs/templates-and-skins.md §5.1.1).
 */

export const PRODUCT_LAYOUTS = ["standard", "terminal", "grid", "specimen", "merch"] as const;
export const PRODUCT_TONES = ["auto", "light", "dark"] as const;

export type ProductLayout = (typeof PRODUCT_LAYOUTS)[number];
export type ProductTone = (typeof PRODUCT_TONES)[number];

export interface ProductDesign {
	layout: ProductLayout;
	tone: ProductTone;
	specLine: string;
	/** Slug of the journal post that tells this product's story, or "". */
	storySlug: string;
	includes: string[];
	steps: string[];
	faq: Array<{ q: string; a: string }>;
	/** Null unless both the label and a safe link are set. */
	enquiry: { label: string; url: string; external: boolean } | null;
	comingSoon: boolean;
	isPreorder: boolean;
	/** Null unless the product is on pre-order and has a batch size. */
	batch: { size: number; filled: number; percent: number } | null;
}

const str = (v: unknown): string => (typeof v === "string" ? v.trim() : "");
const count = (v: unknown): number => (typeof v === "number" && v > 0 ? Math.floor(v) : 0);

function oneOf<T extends string>(options: readonly T[], v: unknown, fallback: T): T {
	return options.find((o) => o === v) ?? fallback;
}

/** Plain text, one item per line. */
export function parseLines(v: unknown): string[] {
	return str(v)
		.split(/\r?\n/)
		.map((l) => l.trim())
		.filter(Boolean);
}

/** A question line, then its answer, with a blank line between pairs. */
export function parseFaq(v: unknown): Array<{ q: string; a: string }> {
	return str(v)
		.split(/\r?\n\s*\r?\n/)
		.map(parseLines)
		.filter((pair) => pair.length >= 2)
		.map(([q, ...a]) => ({ q, a: a.join(" ") }));
}

/** Web, mail and same-site links only: never `javascript:` or `data:`. */
export function safeLink(v: unknown): string {
	const url = str(v);
	return /^(https?:\/\/|mailto:|\/(?![/\\]))/i.test(url) ? url : "";
}

export function parseProductDesign(d: Record<string, unknown>): ProductDesign {
	const comingSoon = d.coming_soon === true;
	const size = count(d.batch_size);
	// Opt-in: a store may already use "On backorder" for ordinary restocks.
	const isPreorder =
		!comingSoon && d.stock_status === "onbackorder" && (d.layout === "merch" || size > 0);
	const filled = Math.min(count(d.batch_filled), size);
	const label = str(d.enquiry_label);
	const url = safeLink(d.enquiry_url);

	return {
		layout: oneOf(PRODUCT_LAYOUTS, d.layout, "standard"),
		tone: oneOf(PRODUCT_TONES, d.tone, "auto"),
		specLine: str(d.spec_line),
		storySlug: str(d.story)
			.replace(/^\/+|\/+$/g, "")
			.replace(/^blog\//, ""),
		includes: parseLines(d.includes),
		steps: parseLines(d.steps),
		faq: parseFaq(d.faq),
		enquiry: label && url ? { label, url, external: /^https?:/i.test(url) } : null,
		comingSoon,
		isPreorder,
		batch:
			isPreorder && size > 0 ? { size, filled, percent: Math.round((filled / size) * 100) } : null,
	};
}
