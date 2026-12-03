---
"@dashcommerce/core": patch
"@dashcommerce/paystack": patch
---

Charge subscription renewals the right amount. Every period now charges the items at full price, their tax and the chosen shipping; a coupon discounts the first payment only.

- Stripe: with flat or table tax, the tax line now recurs with the subscription (renewals were charged without tax), and paid shipping recurs too. A coupon on a subscription is applied to the first invoice only, sized so that invoice equals the cart total; before, subscription checkouts ignored the coupon.
- Core passes the renewal amount to providers as `InitCheckoutInput.renewalAmount`.
- Paystack: the plan is created for the renewal amount. Paystack charges the plan amount for the first payment too, so a coupon on a subscription is refused with a clear message instead of discounting every renewal.
