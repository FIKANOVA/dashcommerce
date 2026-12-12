/**
 * Storefront live stock, read in the browser.
 *
 * Product pages and grids are rendered from content, which only knows the
 * merchant's starting stock. Live stock is DashCommerce's own count, served
 * by the public `stock` route. Pages render a hidden "Sold out" badge with
 * `data-dc-stock-for="<product id>"`; `revealSoldOut()` shows the badges of
 * products that have sold out. It never hides a badge the page rendered
 * visible (the merchant's own "Out of stock" status).
 */

export const STOCK_ROUTE = "/_emdash/api/plugins/dashcommerce/stock";
/** Most ids core's `/stock` route reads at once. */
const MAX_IDS = 50;

/** One product in core's `/stock` answer. */
interface StockRouteItem {
	productId: string;
	tracked: boolean;
	onHand: number | null;
	variants?: Array<{ variantId: string; onHand: number | null }>;
}

function entry(tracked: boolean, onHand: number | null): { inStock: boolean; available: number | null } {
	if (!tracked || onHand === null) return { inStock: true, available: null };
	const available = Math.max(0, onHand);
	return { inStock: available > 0, available };
}

export interface LiveStockEntry {
	inStock: boolean;
	/** Units a shopper may buy, or null for no limit. */
	available: number | null;
	variants?: Record<string, { inStock: boolean; available: number | null }>;
}

/** Live stock for up to 50 products, keyed by product id. Empty on any error. */
export async function fetchLiveStock(ids: string[]): Promise<Record<string, LiveStockEntry>> {
	const unique = [...new Set(ids.filter(Boolean))].slice(0, MAX_IDS);
	if (unique.length === 0) return {};
	try {
		const res = await fetch(`${STOCK_ROUTE}?ids=${encodeURIComponent(unique.join(","))}`, {
			credentials: "same-origin",
		});
		if (!res.ok) return {};
		const body = (await res.json()) as { items?: StockRouteItem[] };
		const out: Record<string, LiveStockEntry> = {};
		for (const item of body.items ?? []) {
			const variants: Record<string, { inStock: boolean; available: number | null }> = {};
			for (const v of item.variants ?? []) variants[v.variantId] = entry(true, v.onHand);
			out[item.productId] = {
				...entry(item.tracked, item.onHand),
				...(Object.keys(variants).length > 0 ? { variants } : {}),
			};
		}
		return out;
	} catch {
		return {};
	}
}

/** Show the "Sold out" badges of products that have sold out. */
export async function revealSoldOut(root: ParentNode = document): Promise<void> {
	const badges = [...root.querySelectorAll<HTMLElement>("[data-dc-stock-for]")];
	const stock = await fetchLiveStock(badges.map((b) => b.dataset.dcStockFor ?? ""));
	for (const badge of badges) {
		const entry = stock[badge.dataset.dcStockFor ?? ""];
		if (entry && !entry.inStock) badge.hidden = false;
	}
}
