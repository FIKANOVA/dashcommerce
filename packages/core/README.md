# @dashcommerce/core

The e-commerce plugin for [EmDash CMS](https://github.com/emdash-cms/emdash).

**Current npm version: 0.3.4.** See the monorepo README for the full feature list and quick start, or [dashcommerce.dev/docs](https://dashcommerce.dev/docs) for guides. Live demo: [demo.dashcommerce.dev](https://demo.dashcommerce.dev).

## Package exports

| Entry | Context | Purpose |
|---|---|---|
| `.` | Vite / build time | Descriptor factory (`dashcommerce()`) — imported in `astro.config.mjs`. Side-effect-free. |
| `./sandbox` | Runtime server | `definePlugin({ hooks, routes })` loaded by the emdash runtime. Sandbox-safe. |
| `./admin` | Browser | React admin pages + dashboard widgets + field widgets. |
| `./astro` | Host SSR | `blockComponents` registry for Portable Text block renderers, and `storefrontCurrency(Astro.cookies)`: the cart's currency (from the `dashcommerce_currency` cookie that cart responses set), to pass as `currency` to `<ProductDetails>`, `<ProductCard>` and `<ProductGrid>`; and `await shopperCurrency(Astro.cookies)`, the same but falling back to the shop's default currency before the shopper has a cart, which is what listings should use so a first visit matches the currency picker. Without a `currency` prop, the components and the product blocks use `shopperCurrency` themselves. Pages that use either vary by that cookie, so a page cache must too. |
| `./astro/components/*` | Host SSR | Storefront Astro components (`<ProductCard>`, `<CartSummary>`, etc.). |
| `./astro/islands/*` | Host SSR + client | React islands (`CartDrawerIsland`, `CheckoutIsland`, etc.). |

## Install

Four steps to add DashCommerce to an existing EmDash + Astro site:

```sh
bun add @dashcommerce/core
```

Register the plugin in `astro.config.mjs`:

```ts
import { dashcommerce } from "@dashcommerce/core";

emdash({ plugins: [dashcommerce()] });
```

Merge the products collection + taxonomies into your seed file, then re-apply:

```sh
bunx dashcommerce-merge-seed
bun emdash seed --on-conflict=update
```

Open `/_emdash/admin/plugins/dashcommerce/settings` and paste your Stripe test keys.

**Want sample data?** Add `--with-demo-catalog` to the merge step to seed six demo products (one per product type) plus `product_category` and `product_tag` terms, so the admin isn't empty on first boot:

```sh
bunx dashcommerce-merge-seed --with-demo-catalog
bun emdash seed --on-conflict=update
```

Re-running is safe — existing products with matching ids are preserved. Swap or delete the demo entries any time from the Products admin.

For a fully-wired reference setup (seed data, storefront pages, Stripe keys), see [`@dashcommerce/starter`](../starter). Full walkthrough: [dashcommerce.dev/docs/getting-started](https://dashcommerce.dev/docs/getting-started).

## Other payment providers

Stripe is built in. A gateway package (for example `@dashcommerce/paystack`) registers its provider with `registerPaymentProvider` when it is imported. For a site:

1. **Import the package where the server runtime loads it before any request**, such as `src/middleware.ts`. Importing it in `astro.config.mjs` is not enough, because that file runs only at build time.
2. **Allow the provider's API host**, which is added to Stripe's hosts and never replaces them:

   ```ts
   emdash({ plugins: [dashcommerce({ allowedHosts: ["api.paystack.co"] })] });
   ```

3. **Choose the provider and enter its keys** in Settings → Payment provider. They are saved as `settings:<id>SecretKey` and `settings:<id>WebhookSecret` (plus `settings:<id>PublicKey` when the provider declares one), masked like Stripe's.
4. **Point the provider's webhooks** at `/_emdash/api/plugins/dashcommerce/checkout/webhook?provider=<id>`.

For provider authors, `PaymentProvider` can declare:

- `credentialFields`: the label, accepted prefixes and help text for the settings form. A `publicKey` field is shown only when declared, for on-page checkout that needs the browser key (Flutterwave Inline); `credentials.publicKey` carries the saved value.
- `webhookHeaders`: the headers that identify its webhooks, besides `x-<id>-signature`. `verifyWebhook` receives every request header, and `credentials` (the provider's saved secret key and webhook secret) for headers signed with the API key rather than the webhook secret.
- `checkoutStyles`: `["hosted", "on_page"]` to offer checkout over the store's page. `initCheckout` then returns `{ kind: "on_page", client }`, and the storefront hands `client` to the provider's browser client. `client` is public: `create-session` sends it to the browser as JSON, so put only what the browser needs in it (Paystack sends `{ accessCode }`), never a secret key or webhook secret.
- `checkConnection`: one read-only call with the saved keys, behind a "Test connection" button in Settings. Return `{ ok, message }`, with `ok: false` and a message the merchant can act on for a wrong or under-permitted key.
- `capabilities.splits`: core computes `allocations` (`vendorId`, `accountReference`, `amountMinor`) and `platformRemainderMinor` when the cart has vendor-owned items. Vendors store their payout account under `paymentAccounts[providerId]`; the provider only routes the amounts core supplies.
- `listPayoutBanks`, `resolvePayoutAccount`, `createPayoutAccount`: optional provider-managed payout onboarding. The Vendors page lists banks or mobile-money channels, verifies the account name when the provider supports it, and creates the account; core stores the masked result on the vendor. A provider that creates an active but unverified account (Paystack's `is_verified: false`) should return `verified: false`; core still accepts it for splits. A provider whose look-up only works in some countries lists them in `payoutVerificationCountries` (ISO-2 codes); elsewhere the form doesn't ask for a look-up and the account is saved unverified.
- `capabilities.splitRefunds`: set `false` when the provider cannot refund a split charge. Core then refuses the refund before calling the provider and points the merchant to its dashboard. Missing means yes (Stripe Connect), though vendor shares are not clawed back.
- `splitSettlement` on a `charge.succeeded` event: optional provider-reported per-account amounts, platform remainder and fee. Core stores it on `Order.providerSplits` for reconciliation; it never changes the shares core computed.
- Keep your own transaction fee on the platform (Paystack's `bearer_type: account`, Flutterwave's default) so each vendor receives exactly the share core computed.
- `capabilities.subscriptions` plus optional `getSubscription`, `cancelSubscription` and `resumeSubscription`: core stores the provider's subscription/plan id from the first `charge.succeeded` that carries `subscription`, records later charges as invoices, and dispatches cancel/resume. Return `ProviderSubscriptionInfo`. A provider that cannot pause or change plans in place can omit those methods; core refuses the action with a readable error. When the provider refuses a cancel or resume (for example the subscription is already inactive there), throw `SubscriptionActionRefusedError` with the reason: `POST /admin/subscriptions/action` answers 409 with `{ error, code: "subscription_action_refused" }` instead of 500.
- `parseWebhookEvent` may return `subscription.updated` for a cancellation or status change outside a charge. Core updates the local row and does not create an order. If the provider's own subscription id differs from the one core stores, send it as `providerSubscriptionRef`: core remembers it whenever an event carries both ids, and matches a later event that carries only the ref.

- `inPersonMethods`, `listTerminals` and `startInPersonPayment`: counter sales (see "Counter sales" below). Declare any of `"phone"`, `"terminal"` and `"link"`. `startInPersonPayment` gets `{ orderDraftId, amount, currency, customer: { email, phone? }, method, allocations?, platformRemainderMinor?, metadata?, returnUrl? }` and returns `{ paymentReference, status }`, plus `paymentUrl` (an https page on the provider) for `link`; core then polls `getPaymentStatus(paymentReference)`, which a counter provider must implement. A `charge.succeeded` webhook for the payment must carry the same `paymentReference` and `orderDraftId`. `metadata` is the same draft metadata online checkout sends; `returnUrl` is where the provider's page sends the customer after paying. Optional: `inPersonSplitMethods` lists the methods that can carry a vendor split (`allocations`, worked out as for online checkout), and `inPersonCurrencies` limits a method to some currencies (for example `{ phone: ["KES"] }`). Other providers can offer `link` the same way, for example with Stripe Payment Links or Flutterwave's hosted link.

`parseWebhookEvent` may return `refund.updated` to move a pending refund to `succeeded` or `failed`. A failed refund stops counting against its order: the refunded total, payment status and order status are worked out again, and stock the refund put back is taken back off.

`parseWebhookEvent` may return `dispute.updated` when a customer disputes a payment (`providerDisputeId`, `paymentReference`, `status` of `open`, `won` or `lost`, `amount` in minor units, `currency`, and `reason` and `dueAt` when known). Core records the dispute on the order paid through that provider, emails the store's admin users once when it first sees the dispute (amount, deadline, "answer it in your <provider> dashboard"; a dispute first seen already won or lost gets wording for that outcome), and counts a lost dispute like a refund, without emailing the customer. A lost dispute that later turns won stops counting: its refund row is marked failed and the order's totals and status are worked out again. When a lost dispute's order was split with vendors, core logs it and the admin order page says the vendor shares were not taken back; nothing is clawed back automatically. A dispute on a subscription renewal (stored as a subscription invoice, not an order) is recorded on that invoice and alerted with the customer's email, but not counted against any order. Give each dispute status change its own `providerEventId` so a repeat delivery is skipped but the next status is not. The Stripe adapter maps `charge.dispute.created`, `charge.dispute.updated` and `charge.dispute.closed`.

Event-level dedup skips a repeated delivery even if the first one failed, so a duplicate side effect never runs. The exception is a failure to confirm the payment with the provider (`getPaymentStatus` throwing or not reporting paid). That failure happens before any side effect, so the provider's retry is processed.

In `refund`, throw `RefundRefusedError` only when it's certain no refund was made: the provider answered refund create with a readable refusal (Paystack's minimum amount, a payment already refunded). Let anything unclear (a timeout, a 5xx, a rate limit, an unreadable answer) throw as a plain error: core then holds the order as unconfirmed (see "Refund outcomes"), which can't refund twice. Before creating a refund, return the one already made for `refundRequestId`, so a retry settles an unconfirmed refund. Core recognises `RefundRefusedError` by its `code`, so a package bundled with its own copy of core works.

A hosted order doesn't wait on the webhook alone. While the thank-you page polls `orders/by-draft`, core asks the provider (`getPaymentStatus`, at most once every 10 seconds per checkout) whether the payment went through, checks the reference, amount and currency against the saved checkout, and records a paid one exactly as the webhook would: same order, stock, emails and subscription. Order creation claims the payment first (an `order-create:<paymentReference>` row in the webhook dedup log), so when the webhook and the return check arrive together only one creates the order and the other is answered as a duplicate. A claim left by a caller that died mid-way is taken over after two minutes. A mismatch or failed payment creates no order and is logged. Stripe still waits for its webhook.

If the provider refuses the cart's currency (an account not enabled for it, say), throw `CurrencyNotSupportedError` from `initCheckout`. Core answers `create-session` with a 400 that tells the customer to choose another currency, instead of a 500.

## Seed merge CLI

`@dashcommerce/core` ships a `dashcommerce-merge-seed` binary (on your `PATH` via `node_modules/.bin`). It writes the `products` collection and `product_category` / `product_tag` taxonomies into your EmDash `seed.json`, replacing any prior DashCommerce entries by slug / name. Unrelated keys in the seed file (settings, content, menus, other collections) are left intact.

```sh
# Typical one-liner after emdash init (fresh DB)
bunx dashcommerce-merge-seed && bun emdash seed --on-conflict=update
```

Or add to `package.json`:

```json
"scripts": {
  "bootstrap": "dashcommerce-merge-seed && bun emdash seed --on-conflict=update"
}
```

Why `--on-conflict=update`? On a first run it's a no-op, but subsequent runs (after a DashCommerce release that tweaks the `products` schema) need it to update the collection in place rather than skipping it.

Options: `--seed <path>` (override file), `--cwd <dir>`, `--with-demo-catalog` (append 6 demo products + curated taxonomy terms). When `--seed` is omitted the CLI uses the same default resolution as `emdash seed`: `.emdash/seed.json` if present, otherwise `package.json` → `emdash.seed`.

Prefer to assemble the seed in TypeScript? Import `mergeDashCommerceSeed(seedObject, { withDemoCatalog })` from the package root — same dedupe rules as the CLI. The demo catalog is also exported directly as `DEMO_PRODUCTS`, `DEMO_PRODUCT_CATEGORY_TERMS`, and `DEMO_PRODUCT_TAG_TERMS` for cherry-picking.

## Runtime surface

### Public routes (storefront)

All paths mount under `/_emdash/api/plugins/dashcommerce/`.

```
GET    /cart                              Current cart (creates if missing; re-runs recalculate)
POST   /cart/items                        Add line item
PATCH  /cart/item?lineId={id}             Update qty
DELETE /cart/item?lineId={id}             Remove line
DELETE /cart/clear                        Empty cart (keeps session)
POST   /cart/currency                     Switch currency (empty cart only)
POST   /cart/coupon                       Apply coupon
DELETE /cart/coupon/remove?code={code}    Remove coupon
POST   /cart/shipping-location            Set country + region + postal + area (hosted checkout pre-flight)
GET    /cart/shipping-regions             Countries, regions and areas the shipping zones name, and postcode countries
POST   /cart/shipping-address             Full address (embedded checkout)
POST   /cart/contact                      Email + billing address
POST   /cart/shipping-methods             List rates for current ship-to
POST   /cart/shipping-method              Choose method id
GET    /cart/restore?token={t}            Abandoned-cart recovery link

POST   /checkout/create-intent            Embedded Elements: create PaymentIntent
POST   /checkout/create-session           Hosted Checkout: create Checkout Session
GET    /checkout/mode                     Which mode is active (hosted | embedded)
POST   /checkout/webhook                  Stripe webhook sink (signature-verified)

GET    /orders/by-draft?id={draftId}      Poll order status after checkout

GET    /downloads/serve?token={t}         Signed-URL download delivery

GET    /reviews/list?productId={id}       Paginated reviews
POST   /reviews/item                      Submit a review (moderation queue)

GET    /config-check                      Read-only health check (Stripe keys present, etc.)

GET    /stock?ids={id,id}                 Live on-hand for product cards (plugin `stock_levels`, not published `stock_quantity`)
```

Regions are ISO 3166-2 subdivision parts (`30` for Nairobi City). `cart/shipping-location`, `cart/shipping-address` and `cart/contact` take `KE-30` as `30` and a county or state name the shop knows ("Nairobi") as its code. In a country where a shipping zone names regions, a region the zones don't name is kept only if it is a real region (Mombasa stays `28`, priced as elsewhere); anything else is stored as no region, which gets the country-wide rate. Table tax rates match regions the same way, so a rate saved as "Nairobi" still applies to `30`. After a hosted Stripe payment the order keeps the cart's region rather than Stripe's free-text state.

A shopper's new checkout attempt replaces their earlier one, so it can't be paid as well: `checkout/create-intent` cancels the earlier PaymentIntent, and on hosted Stripe Checkout `checkout/create-session` expires the earlier Checkout Session (both recorded on the shopper's stock hold; the last hosted session is also kept for 24 hours in its own pointer, since Stripe keeps it payable that long after the 15-minute hold ends). If Stripe won't, because the earlier payment succeeded or is still settling, the new attempt gets 409 `earlier_payment_processing`. A replaced attempt still paid later becomes an on-hold order with `metadata.duplicateOfOrderId`, for the merchant to refund.

### Shipping zones

A zone lists the places it delivers to, and its methods give the rates. Each location is a country, optionally narrowed to some of its regions, postcodes or delivery areas:

```json
{ "name": "Lisbon", "locations": [{ "country": "PT", "postcodes": ["1000-1999", "2600"] }] }
{ "name": "Westlands", "locations": [{ "country": "KE", "regions": ["30"], "areas": ["Westlands", "Kilimani"] }] }
```

- A location with no regions, postcodes or areas covers the whole country. With more than one, an address must match all of them.
- A postcode entry is a prefix (`00100`, `SW1`, or `SW1*`) or an inclusive range of digits with ends of the same length (`1000-1999`). A range compares the postcode's first digits, as many as its ends have, so `1100-148` falls in `1000-1999`. A hyphen between digit groups of different lengths is part of a postcode, not a range: `1000-001` is matched as a prefix.
- Postcodes compare without case or spaces, like table tax rates: `sw1a 1aa` matches `SW1`. The admin route stores entries that way and refuses a malformed entry or a range that starts after it ends with a 400.
- An outward code followed by a space (`SW1 `, `EC1A `, `M5V `) matches that outward code only: `SW1 ` takes SW1 postcodes but not `SW10 1AA`, which the plain prefix `SW1` would. It is stored with its trailing space. A postcode typed without a space has its last three characters taken as the inward code.
- An area is a town, district or estate the shop delivers to (`Westlands`, `Lekki`, `Dubai Marina`), for places where people don't use postcodes. It matches the address's `city` without case, accents or extra spaces. The admin route trims and de-duplicates areas and refuses one over 80 characters, with markup or control characters, or more than 200 per location.
- A location with postcodes matches only an address whose postcode matches one entry; one with areas only an address in one of them. An address without a postcode or area gets the zone that covers the rest of its region or country.
- Zones are tried by `order`, lowest first. Among matching zones with the same order, an area match beats a postcode match, which beats a region match, which beats a country-wide zone, so a "Westlands" zone works next to "Nairobi" and "Kenya" zones on the default order.
- Local pickup is offered from every zone that covers the address, not only the one that sets the delivery rate. Put the pickup method on the zone its pickup point serves, usually the country or county, and shoppers there see it whatever area or postcode they give.

`cart/shipping-regions` also returns `postcodes`, the countries where a zone lists postcodes; `shipsTo`, the countries the zones cover (every country when no zone lists one); and `areas`, the areas by country, with those on locations that name regions listed by region. Hosted checkout shows the country as a dropdown of `shipsTo`, named in the shopper's language and sent as ISO-2; offers the postcode, labelled "for local rates", only in the postcode countries and never requires it, so a shopper who only wants pickup is never blocked; and shows an Area dropdown, with "Somewhere else" for the wider rate, where zones list areas. It fetches the rates again when any of these change. Its address inputs carry the standard `autocomplete` tokens, so browsers fill them from saved addresses.

`cart/shipping-location`, `cart/shipping-address` and `cart/contact` take an optional `area`, stored as the address's `city`, and refuse one that isn't plain text of at most 80 characters with a 400. Areas never affect tax. `cart/shipping-location`, `cart/shipping-address` and `cart/contact` refuse a postcode longer than 16 characters or with anything but letters, digits, spaces and hyphens. `checkout/create-session` and `checkout/create-intent` re-quote shipping with the same matching before taking payment.

### Admin-gated routes

Same prefix, gated by emdash's admin auth:

```
GET    /admin/settings                    Read all settings:* keys
POST   /admin/settings                    Write (validated via schema)
POST   /admin/stripe/ping                 Live-key sanity check
POST   /admin/payments/check-connection   Same check for another provider ({ providerId })
GET    /admin/orders, /admin/orders/:id   Order list + detail
POST   /admin/orders/:id/refund           Full or partial refund
PATCH  /admin/orders/:id/status           Transition order status (triggers review-request etc.)
POST   /admin/stock/set                   Set live on-hand for a product or variant `{ productId, variantId?, quantity }`
GET    /admin/customers …                 Customer CRUD
GET    /admin/reports/revenue             Range-sliced revenue with comparison
GET    /admin/reports/top-products        Best sellers by qty or revenue
GET    /admin/reports/top-customers       Lifetime-value leaderboard
GET    /admin/reports/mrr                 Active subscription MRR by currency
POST   /admin/shipping/check          "Check an address": zone, reason and rates per currency (read-only)
GET    /admin/stock                       Live stock for tracked products and variants (admin only)
POST   /admin/stock/set                   Set live stock { productId, variantId?, quantity } (admin only)
GET    /admin/stock/drafts                Stock-only drafts dry run (admin only, reads only)
… plus coupons, vendors, shipping zones/methods, tax rates, subscriptions, reviews moderation, menu, customer-portal-session
```

### Hooks

- `content:beforeSave` on the `products` collection — field validation (price map, variants, stock, shipping class)
- `content:afterPublish` (and `content:afterSave`) on `products` — a newly published `stock_quantity` resets live stock (see [Live stock](#live-stock))
- `cron` — stock-lock sweep (5 min), abandoned-cart reminders (hourly), subscription renewals dry-check
- `plugin:install` — seed default settings (`taxMode=flat`, currencies, download TTLs, etc.)
- `plugin:activate` — assert Stripe keys present; emit config warnings if not

### Plugin storage collections

24 collections declared in [`storage-collections.ts`](./src/storage-collections.ts):

```
orders · order_items · refunds · refund_dispatches · abandoned_cart_reminders
customers · customer_addresses · product_variants
coupons · coupon_usage · shipping_zones · shipping_methods · shipping_classes
tax_rates · subscriptions · subscription_invoices · reviews · review_summaries
vendors · vendor_payouts · inventory_ledger · stock_levels · download_grants
stripe_events
```

Plus one *content* collection declared by the host via `defineProductsCollection()`:

```
products  (lives on host content, not plugin storage — emdash restriction)
```

### KV namespaces

Prefixes `ctx.kv` uses under the hood:

```
settings:*                  plugin configuration (tax mode, currencies, Stripe keys, etc.)
cart:{sessionId}            active carts (30-day TTL via cookie)
lock:{productId}:{variant}  stock soft-locks during checkout
abandoned:{sessionId}       abandoned-cart marker (sent / not sent)
email-throttle:{category}:* per-customer email de-duplication keys
```

## Admin surface

React pages served at `/_emdash/admin/plugins/dashcommerce/*`:

- Orders (list, detail, refund, status transitions, online or counter filter)
- Stock (live stock per product and variant; set a count)
- Counter sale (sell in person: phone prompt, Pay on their phone, or card terminal; off until an admin turns it on)
- Customers (list, detail, order history)
- Coupons (CRUD + usage reports)
- Shipping (zones + methods + classes)
- Tax (mode + flat rate + rate table + Stripe Tax status). In the rate table, rates at different priorities add up; at the same priority only the most specific match applies (postcode, then region, then country)
- Subscriptions (list, detail, pause/resume, invoice history)
- Reviews (moderation queue, bulk approve/reject)
- Vendors (invite, onboarding status, payout history)
- Menus (storefront nav editor, nested up to 4 levels)
- Reports (revenue + top products + top customers + MRR)
- Settings (all `settings:*` keys with per-key validation)
- Dashboard widgets: Revenue, Low Stock, Recent Orders, Pending Reviews, Failed Renewals

Editors run the shop day to day; refunds and payment settings are for EmDash Admins only.

EmDash refuses a private plugin route to anyone without the route's `permission`, and a route that declares none needs `plugins:manage`, which only Admins hold. The admin routes behind the Orders, Customers, Coupons, Shipping, Tax, Subscriptions, Reviews, Vendors, Reports, Settings and Counter sale pages, and the dashboard widgets, declare `plugins:read` (Editors and up), the permission EmDash's admin uses to show plugins and their pages. EmDash checks one permission per route, not per method, so DashCommerce checks the caller's role (`ctx.user.role`) itself on the money actions:

- `POST /admin/orders/refund` — 403 "Only an admin can issue refunds."
- `POST /admin/settings` with the payment provider, checkout mode, Stripe keys or a provider's keys — 403 "Only an admin can change payment settings." Other settings save as before.
- `POST /admin/settings` with the marketplace switch (`connectEnabled`) or the platform fee (`connectPlatformFeePercent`) — 403 "Only an admin can change vendor payout settings."
- `POST /admin/settings` with counter sales on or off, the counter's idle time or the store email — 403 "Only an admin can change counter sale settings."
- `POST /admin/orders/status` to Refunded or Partially refunded — 403 "Only an admin can mark an order refunded." A refunded status should come from a real refund; an admin can still set one by hand for a refund made in the provider's dashboard. The order page hides those two statuses from non-admins.
- `POST /admin/stripe/ping` and `POST /admin/payments/check-connection` — admin-only, since only an admin can set the keys they test.
- `POST /admin/subscriptions/action` (cancel, resume) — 403 "Only an admin can change a subscription."
- Vendor payout changes: `POST`/`PATCH /admin/vendors/item`, `/admin/vendors/onboard-link`, `/admin/vendors/payout-account` and its `/resolve` — 403 "Only an admin can manage vendor payouts." Listing vendors stays open.

Editors can still change things that affect what customers pay: they create and edit coupons, shipping rates and tax rates, change the tax mode, flat tax rate and currencies in Settings, and set an order to processing, on hold, completed or cancelled. None of these moves money at the provider; cancelling changes the order's status only. `POST /admin/stock/set` writes live on-hand in `stock_levels` plus a ledger entry. Publishing the same `stock_quantity` again is a no-op in EmDash, so this is how a merchant restocks back to the published baseline.

Routes that are Admin-only throughout declare no permission, so EmDash refuses Editors before DashCommerce runs: `/admin/orders/refund`, `/admin/shipping/check`, `/admin/subscriptions/action`, `/admin/vendors/onboard-link`, `/admin/vendors/payout-account` and its `/resolve`, `/admin/vendors/refresh`, `/admin/vendors/payouts`, `/admin/stripe/ping`, `/admin/payments/check-connection`, and the Stock page's `/admin/stock` list and `/admin/stock/drafts` check. EmDash 0.37 has no route permissions, so there only Admins reach any admin route.

A call with no signed-in user is refused. The order detail and settings responses carry `canRefund` and `_canManagePayments`, so the admin shows non-admins a short note instead of the refund form and greys out the payment cards.

### Refund outcomes

`POST /admin/orders/refund` answers one of three ways:

| Outcome | HTTP | Body | When |
|---|---|---|---|
| Recorded | 200 | `{ refund }` | The provider returned a refund: `succeeded`, `pending` or `failed` |
| Refused | 422 | `{ error: { code: "REFUND_REFUSED", message } }` | Nothing was refunded: core's own checks stopped it (over the balance, wrong currency, no payment reference, a split the provider can't refund, provider not configured), or the provider clearly refused |
| Unconfirmed | 409 | `{ error: { code: "REFUND_UNCONFIRMED", message, refundRequestId, amount, currency, reason?, restock? } }` | Anything else: a timeout, a provider 5xx, an unreadable answer, a failure after the provider answered |

Bad input (no amount or currency, a malformed `refundRequestId`) stays 400, and an unknown order 404.

After a 409, core holds the order (`refund-unconfirmed:<orderId>` in KV) until the same `refundRequestId` ends recorded or refused. While it's held, any other refund for that order, or the same id with another amount or currency, gets the same 409 and no provider call. The order detail returns the hold as `unconfirmedRefund` (or `null`), so the admin's refund card stays locked to it after a reload, in another tab, or for another admin, and offers "Check refund status", which resends the same request id. Each provider finds a refund it already made for that id rather than make another: Paystack by the tag in its merchant note, Stripe by `metadata.refundRequestId` (its Idempotency-Key lasts only 24 hours), Flutterwave by its tag and dispatch reservation.

If the provider's refund webhook records the refund before the retry (Stripe's `charge.refunded`), the retry finds that row and returns it without counting the refund twice. The two limits are an unconfirmed Stripe refund made before refunds carried `metadata.refundRequestId`, which is matched by its Stripe refund id instead, and two different refunds submitted at the same instant: the hold is written only after an unclear answer, so both can reach the provider.

### Live stock

DashCommerce keeps live stock itself, in the `stock_levels` storage collection, one record per product (and per variant). It never writes stock to the product.

Why: on EmDash 1.6, a plugin's `ctx.content.update` on a collection with revisions (products have drafts and revisions) saves a draft revision and leaves the live row alone. Earlier versions wrote each sale's stock that way, so live stock never went down and each sale left a stock draft on the product.

How it counts:

- **Starting stock.** The product's Stock quantity field (`stock_quantity`), or a variant's `stockQuantity`, is the merchant's number. The first time DashCommerce reads a product it creates the stock record from the live (published) value and the ledger (see the clean-up below). No migration is needed.
- **Movements.** Every paid order, counter sale, refund or cancellation restock, failed-refund reversal and admin Set adds one row to `inventory_ledger`. Rows are only ever added.
- **Live stock** = starting stock + the sum of ledger rows since the starting stock was set. Two orders paid at the same moment each add their own row, so neither is lost. If both pass the stock check for the last unit, live stock shows below zero rather than hiding a sale: the order is logged as oversold, and Admin → Stock and the Low Stock widget show it as "oversold by N".
- **Short reads.** A read only scans that product's (or variant's) rows. When it sums more than 50 rows, rows older than a minute are folded into the record's starting count with a conditional write: the count stays the same, and of two readers doing this at once only one write lands. The storefront `stock` route may be cached for 15 seconds; the cart and checkout always check again.
- **The baseline rule.** Publishing a product with a different Stock quantity makes that number the new starting stock, from that moment; older ledger rows stop counting. Saving a draft changes nothing. Publishing the same number again doesn't reset stock, so to restock to the old number use Stock → Set. Changing a variant's `stockQuantity` works the same way.
- **Who reads it.** Checkout stock checks and holds, the oversell guard, cart quantity limits, the counter product list, the Low Stock widget, Admin → Stock, and the storefront (the `stock` route: sold-out badges on product cards and the add-to-cart button's limit). The product's Stock status ("Out of stock") still stops sales on its own.

Multi-location stock isn't supported yet; the record keeps room for a location key.

#### Clean-up for existing shops

Upgrading needs no data change, but check two things:

1. **Counts correct themselves.** On EmDash 1.6, sales before this release never lowered the live number. The first stock record is worked out from the ledger, not from the product's dates, so a later unrelated publish doesn't hide those sales:
   - Each old row recorded the level it wrote, so `newStockLevel - delta` is the live number it read. Reading newest first, the rows written against the same number are counted; the first row written against another number is where the merchant set it, and older rows don't count. A mug at 25 with 9 paid orders since shows 16.
   - If a publish pushed one of the old stock drafts live (say 24), the rows still read 25 and are counted from 25.
   - Where the old writes did reach the live number (a products collection without revisions, or variants), the rows chain (each read the level the one before wrote) and the newest wrote today's number. Nothing is added then, so nothing is counted twice.
   - After the record exists, only a merchant change resets it: publishing a different Stock quantity, or Stock → Set (an adjustment).
2. **Stock-only drafts.** Each earlier sale left a draft with the new stock number on the product. Publishing one would set Stock quantity to that old number and reset live stock to it. In Settings → Stock-only drafts (admins only), "Check for stock-only drafts" lists the products with such a draft. It only reads. EmDash's plugin API can't discard a draft, so for each product:
   - **Only stock changed**: open the product and choose Discard changes.
   - **Also has your edits** ("mixed"): set Stock quantity back to the live number in the draft, then publish.

   On EmDash 1.6 and later DashCommerce asks for the `content:revisions:read` capability so it can read drafts and tell these apart. On older versions it lists every product with a draft.

### Counter sales

Counter sales are **off until an admin turns them on** (Settings → Counter sales → "Turn on counter sales"; `settings:counterSalesEnabled`). While off, every counter route answers 404 and there is no way in from the admin. Counter sale has no sidebar entry, because EmDash's sidebar can't hide an entry at runtime; once on, Orders shows "New counter sale" and Settings links to it (`/_emdash/admin/plugins/dashcommerce/counter`). Only Admins can turn it on or change the idle time.

The **Counter sale** page sells in person from the same products and stock as the shop. Staff add products, then choose how the customer pays: a prompt on the customer's phone (M-PESA through Paystack), **Pay on their phone**, or a card terminal when the provider lists one. Methods are offered for the sale's currency only: Paystack's prompt is KES only, so elsewhere Pay on their phone is the default.

**Pay on their phone** shows the provider's own payment page (Paystack's checkout, with whatever channels the shop has turned on there: card, bank transfer, USSD, mobile money, Apple Pay) as a QR code for the customer to scan. The QR code is drawn by the page itself (`src/admin/qr.ts`), with no outside service. Staff can also tap **Share on WhatsApp** (a `wa.me` link with the message filled in, to the customer's number when one with a country code was typed), **Send by SMS** (an `sms:` link) or **Copy link**; nothing is sent until staff tap send in their own app. When staff enter the customer's email, the link is emailed with the shop's EmDash email. The message holds only the total, the shop's name and the link. The link is shown only while the sale waits; a customer who pays after the time-out still gets their order (the late-payment path below). A card declined on the provider's page doesn't end the sale, since the customer can try again there.

Every counter screen says a sale is paid only when the screen says **Paid**, never because of a customer's SMS or screenshot. After a set time without use (15 minutes by default, 1 to 240 in Settings, `settings:counterIdleMinutes`) the page closes the counter: it clears the sale on screen and anything typed, and staff open it again. A payment already started still becomes an order.

**Vendor products** can be sold at the counter by the methods the provider says can split the payment (`inPersonSplitMethods`; Paystack: Pay on their phone only). Core works out each vendor's share exactly as for online checkout and the provider sends it. The split is recorded on the order whichever path creates it: from the webhook, or, when the status check gets there first, from the settlement the provider's status lookup reports (`PaymentStatusResult.splitSettlement`) or else the shares core sent, kept with the counter sale. A sale with a vendor's product is offered only those methods, and where none applies it is refused with "sell it online". Stock is held while the customer pays (15 minutes at most). The page checks `admin/counter/status` every 3 seconds and shows "Paid. Order 1042", or "Cancelled or declined" / "Timed out" (after 5 minutes) with a Retry button; a failed or timed-out sale releases the stock. If the customer still pays after a time-out, the order is still created: by the webhook, or by the status check, which asks the provider again about a timed-out sale and about any terminal sale (a card can be tapped after the page stops waiting). The page keeps checking a failed terminal sale, warns before "New sale" drops one that may still be paid, and Retry sends `retryOf`: the route refuses with 409 if the earlier attempt was paid or is still waiting, and links the two so a second payment is held for review.

The customer's email and phone are optional. With an email, the order, the customer record and the receipt use it. Without one, the order goes to a shared walk-in customer (`walk-in@counter.invalid`, which keeps no phone number) and no receipt is sent, so the sale isn't counted on the seller's own customer record; the seller's email is still given to the payment provider, which needs one to take the payment. A phone given on a terminal sale is kept on the order's address (a phone sale uses the prompt number).

The webhook and the status check can confirm the same payment at once. Order creation first claims the payment (a row with a unique key in the webhook dedup log), so the second caller stops before any side effect and is answered as a duplicate; a failed creation releases the claim.

The order is created through the same path as an online order (stock, coupons, receipt email), from the signed webhook or the status check, whichever confirms first. It carries `channel: "in_person"` and `soldBy` (the seller's EmDash user id); `GET /admin/orders?channel=in_person` (or `online`) filters by it. A sale with no customer email uses the seller's own email for the provider and the receipt. Subscription products are sold online only for now, and the product list covers simple prices (not variant pickers) and scans up to 200 products.

```
GET    /admin/counter/setup               Provider, methods, splitMethods, terminals, currency, idleMinutes
GET    /admin/counter/products?q=         Products priced in the shop currency (vendor: true on a vendor's)
POST   /admin/counter/sale                { lines, method, customerEmail?, customerPhone?, currency? }
                                          method: { type: "phone", phone } | { type: "terminal", terminalId } | { type: "link" }
GET    /admin/counter/status?draft={id}   pending (paymentUrl for a link) | paid (orderNumber) | failed (declined | timed_out)
```

The counter routes allow Editors and Admins (`ctx.user.role` 40 or more) and refuse anyone else, or a call with no user, with 403. Refunds of counter sales stay admin-only. The counter routes declare `plugins:read`, so EmDash lets Editors through (on EmDash 0.37, which has no route permissions, only Admins).

The admin follows the EmDash admin's light or dark mode: its colours come from EmDash's theme tokens, with light fallbacks for hosts without them. It uses CSS `color-mix()`, so it needs a browser from 2023 or later (Chrome 111, Safari 16.2, Firefox 113).

To restyle it, set any of these CSS variables in your admin: `--dc-card-bg`, `--dc-card-fg`, `--dc-text-muted`, `--dc-text-subtle`, `--dc-label`, `--dc-input-bg`, `--dc-input-fg`, `--dc-border`, `--dc-hairline`. Status badges, destructive buttons, dialog backdrops and shadows use fixed colours that read the same in both modes.

Field widgets (for use in any collection via `widget: "dashcommerce:<name>"`):

- `vendor-select` — picks a vendor from `vendors` storage
- `price-map` — multi-currency price input, respects `settings:enabledCurrencies`

Portable Text blocks (for any rich-text field):

- `product-embed` — single product card by slug
- `product-grid` — N products from a category slug
- `review-quote` — inline quote of an approved review

## Events & emails

The plugin sends these transactional emails via `ctx.email.send` (HTML + plain text):

| Event | Template | Triggered by |
|---|---|---|
| Order receipt | `emails/receipt` | Webhook `charge.succeeded` / `checkout.session.completed` |
| Refund | `emails/refund` | Webhook `charge.refunded` or admin refund POST |
| Subscription renewed | `emails/subscription-renewed` | Webhook `invoice.payment_succeeded` (cycle only) |
| Dunning | `emails/dunning` | Webhook `invoice.payment_failed` |
| Abandoned cart | `emails/abandoned-cart` | Hourly cron, per `settings:abandonedCartDelayHours` |
| Review request | `emails/review-request` | Order status → `completed` on physical items |
| Vendor invite | `emails/vendor-onboarding` | `startOnboarding()` in `vendors/onboarding.ts` |
| Vendor activated | `emails/vendor-onboarding` | Webhook `account.updated` when `chargesEnabled` flips true |
| Vendor payout | `emails/vendor-payout` | Webhook `payout.paid` |

All senders are idempotent via `ctx.kv` de-dup keys.

## Development

```sh
bun install
bun run typecheck
bun run build          # tsdown bundles index + sandbox-entry + admin/entry
bun run dev            # tsdown --watch
bun test               # 66 tests across money / cart / coupons / webhook / tokens / split
```

`src/astro/` is shipped as source — it is NOT bundled. It imports `.astro` components that rolldown can't compile; the host's Astro build resolves the imports at consumer build time.

## License

MIT
