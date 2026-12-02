---
"@dashcommerce/core": patch
"@dashcommerce/paystack": patch
---

Paystack subscriptions: early events, cancel at period end and keep. A `subscription.create` that arrives before the first `charge.success` is now kept for up to seven days and applied when that charge creates the subscription, instead of being dropped. Core stores the provider's subscription code and token on the subscription (`providerSubscriptionRef`, `providerSubscriptionToken`, the token never sent to the admin) from webhooks and action replies, and passes them back to `cancelSubscription`, `resumeSubscription` and `keepSubscription`. Paystack implements `keepSubscription` with its enable endpoint, so "Keep subscription" shows for a Paystack subscription that is cancelling at period end. A new `subscriptionCancel: "period_end"` capability tells the admin a provider's cancel ends the subscription when the paid period does: Paystack rows offer "Cancel at period end" with matching wording instead of "Cancel now". The Subscriptions table shows each provider's label rather than its id.
