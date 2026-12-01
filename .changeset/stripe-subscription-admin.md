---
"@dashcommerce/core": patch
---

Fix Stripe subscriptions in the admin. The billing period now comes from the subscription item, where current Stripe API versions (2025-03-31 onwards) send it, with the subscription's own fields as the fallback for older versions; before, the admin showed the period ending today and the cancel dialog the wrong end date. A subscription whose collection is paused at Stripe (`pause_collection` set) is stored as `paused`, from the webhook and straight after the admin's Pause, so Resume appears; Resume clears it. A new "Keep subscription" action undoes a cancel-at-period-end before the period ends. Payment providers opt in with an optional `keepSubscription` method; the admin only offers it for Stripe and providers that implement it.
