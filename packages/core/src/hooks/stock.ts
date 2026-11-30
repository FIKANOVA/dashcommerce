/**
 * Merchant stock edits.
 *
 * DashCommerce owns live stock (see `inventory/stock.ts`); the product's
 * `stock_quantity` is the merchant's starting number. When a product is
 * published with a different number, that number becomes the new baseline.
 *
 * Both hooks re-read the product's live row rather than trusting the event
 * payload: on a collection with revisions a draft save leaves the live row
 * as it was, so a draft never resets stock. `content:afterSave` covers
 * collections without revisions, where a save goes straight to live.
 */

import type { ContentHookEvent, ContentPublishStateChangeEvent, PluginContext } from "emdash";
import { resetFromLiveProduct } from "../inventory/stock";
import { normalizeProductFields } from "../products/normalize";
import { PRODUCTS_COLLECTION_SLUG } from "./content";

async function syncFromLive(ctx: PluginContext, collection: string, content: Record<string, unknown>) {
	if (collection !== PRODUCTS_COLLECTION_SLUG || !ctx.content) return;
	const id = typeof content.id === "string" ? content.id : null;
	if (!id) return;
	const live = await ctx.content.get(PRODUCTS_COLLECTION_SLUG, id);
	if (!live || live.status !== "published") return;
	const fields = normalizeProductFields(live.data as Record<string, unknown>);
	const result = await resetFromLiveProduct(ctx, id, fields);
	if (result === "reset") {
		ctx.log.info("Stock reset from the published product", {
			productId: id,
			stockQuantity: fields.stockQuantity,
		});
	}
}

export async function productAfterPublish(
	event: ContentPublishStateChangeEvent,
	ctx: PluginContext,
): Promise<void> {
	await syncFromLive(ctx, event.collection, event.content);
}

export async function productAfterSave(event: ContentHookEvent, ctx: PluginContext): Promise<void> {
	await syncFromLive(ctx, event.collection, event.content);
}
