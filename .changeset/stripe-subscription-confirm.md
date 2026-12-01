---
"@dashcommerce/core": patch
---

Confirm Stripe subscription checkouts on the thank-you page. A paid subscription-mode `checkout.session.completed` now creates the first-period order (stock, coupon usage, lock release, receipt and download grants as for any order), as the Paystack subscription path does on its first charge, and links it to the subscription whichever webhook lands first. The page said "We couldn't confirm your payment" after every Stripe subscription checkout because no order existed and the draft was deleted. Webhook retries and `invoice.paid` / `payment_intent.succeeded` for the first invoice never add a second order. A `customer.subscription.*` event that arrived before the customer existed no longer leaves the subscription's customer blank: the next event, or the checkout session, fills it in.
