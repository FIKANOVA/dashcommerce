/**
 * Public read-only route: storefront health check.
 *
 *   GET /config-check
 *   →  { stripeSecretConfigured, stripePublishableConfigured,
 *        stripeWebhookConfigured, defaultCurrency, connectEnabled }
 *
 * Used by the storefront to render "you still need to configure X"
 * banners on /checkout and similar pages. Returns booleans only — no
 * key material ever leaves the server, even masked.
 *
 * No authentication: the storefront must be able to read this from
 * unauthenticated page loads, and the shape is non-sensitive (the
 * published/unpublished state of a merchant's Stripe setup is already
 * observable by trying to check out).
 */

import type { PluginContext, RouteContext } from "emdash";
import {
	DEFAULT_PAYMENT_PROVIDER_ID,
	getPaymentProvider,
	loadPaymentProviderCredentials,
	providerCheckoutStyles,
	providerTakesCurrency,
} from "../payment-provider";
import { pricedCurrencies } from "../products/priced-currencies";

/** The active provider, for a storefront that isn't tied to Stripe. Never any secret. */
async function activeProviderSummary(ctx: PluginContext) {
	const id = (await ctx.kv.get<string>("settings:paymentProvider")) ?? DEFAULT_PAYMENT_PROVIDER_ID;
	const checkoutMode = (await ctx.kv.get<string>("settings:checkoutMode")) ?? "hosted";
	const provider = getPaymentProvider(id);
	if (!provider) return { id, label: id, configured: false, registered: false, checkoutMode };
	const creds = await loadPaymentProviderCredentials(ctx.kv, id);
	return {
		id,
		label: provider.label,
		configured: Boolean(creds?.secretKey && creds.webhookSecret),
		checkoutMode,
		checkoutStyles: providerCheckoutStyles(provider),
	};
}

/**
 * The currencies shoppers can pick: turned on in Settings, taken by the
 * payment provider and used by a product's price. A rule that would leave
 * nothing (no prices set yet, say) is skipped, so the picker still works
 * while the shop is being set up.
 */
async function shopperCurrencies(
	ctx: PluginContext,
	enabled: string[] | null,
	fallback: string | null,
	providerId: string,
): Promise<string[]> {
	const turnedOn = Array.isArray(enabled) ? enabled : fallback ? [fallback] : [];
	const taken = turnedOn.filter((c) => providerTakesCurrency(providerId, c));
	const payable = taken.length > 0 ? taken : turnedOn;
	const priced = await pricedCurrencies(ctx, payable).catch(() => payable);
	return priced.length > 0 ? priced : payable;
}

export const configCheckRoutes = {
	"config-check": {
		public: true,
		handler: async (_routeCtx: RouteContext, _ctx?: PluginContext) => {
			const ctx = (_ctx ?? (_routeCtx as unknown as PluginContext)) as PluginContext;
			const [sk, pk, ws, cur, enabled, connect] = await Promise.all([
				ctx.kv.get<string>("settings:stripeSecretKey"),
				ctx.kv.get<string>("settings:stripePublishableKey"),
				ctx.kv.get<string>("settings:stripeWebhookSecret"),
				ctx.kv.get<string>("settings:defaultCurrency"),
				ctx.kv.get<string[]>("settings:enabledCurrencies"),
				ctx.kv.get<boolean>("settings:connectEnabled"),
			]);
			const active = await activeProviderSummary(ctx);
			const listed = await shopperCurrencies(ctx, enabled, cur, active.id);
			const body = {
				stripeSecretConfigured: Boolean(sk),
				stripePublishableConfigured: Boolean(pk),
				stripeWebhookConfigured: Boolean(ws),
				defaultCurrency:
					cur && listed.length > 0 && !listed.includes(cur) ? listed[0] : (cur ?? null),
				enabledCurrencies: listed,
				connectEnabled: Boolean(connect),
				paymentProvider: active,
			};
			return new Response(JSON.stringify(body), {
				status: 200,
				headers: { "Content-Type": "application/json" },
			});
		},
	},
};
