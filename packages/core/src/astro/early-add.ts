/**
 * A tap on "Add to cart" before the button's code has loaded. The page shows
 * the button straight away, but it does nothing until its island hydrates,
 * about a second later on a slow connection. The script notes the tap and the
 * quantity on the island; `AddToCartIsland` adds the item when it loads.
 */

const BUTTON = ".dc-add-to-cart .dc-qty-row button";

/** Inline, before the island. Runs once per page; `aria-busy` tells the shopper the tap was heard. */
export const EARLY_ADD_SCRIPT = `(function(){if(window.__dcEarlyAdd)return;window.__dcEarlyAdd=1;document.addEventListener("click",function(e){var b=e.target&&e.target.closest&&e.target.closest("${BUTTON}");var i=b&&b.closest("astro-island[ssr]");if(!i||b.disabled)return;var q=i.querySelector(".dc-qty-row input");i.setAttribute("data-dc-early-add",q&&q.value||"1");b.setAttribute("aria-busy","true")},true)})()`;

interface EarlyIsland {
	getAttribute(name: string): string | null;
	removeAttribute(name: string): void;
	querySelector(selector: string): { removeAttribute(name: string): void } | null;
}

/** The quantity of an early tap, or null when there was none. Taking it clears it, so it is added once. */
export function takeEarlyAdd(island: EarlyIsland | null | undefined): number | null {
	const noted = island?.getAttribute("data-dc-early-add");
	if (!island || !noted) return null;
	island.removeAttribute("data-dc-early-add");
	island.querySelector(BUTTON)?.removeAttribute("aria-busy");
	return Math.max(1, Math.floor(Number(noted)) || 1);
}
