---
"@dashcommerce/core": patch
---

Index customers by `stripeCustomerId`. `customer.subscription.*` webhooks find the local customer by its Stripe customer id, and EmDash refuses a lookup on a field the collection doesn't index, so every paid Stripe subscription answered 500 "Cannot query on non-indexed field 'stripeCustomerId'" and its subscription was never recorded. The route test harness now also refuses `orderBy` and `count` on fields a collection doesn't index, as EmDash does.
