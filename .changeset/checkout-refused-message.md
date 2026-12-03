---
"@dashcommerce/core": patch
"@dashcommerce/paystack": patch
---

Show the shopper why a checkout was refused. A provider can throw the new `CheckoutRefusedError` from `initCheckout` when the shopper can fix the cart; core answers `checkout/create-session` with a 409 and its message, which the checkout page shows, instead of a 500 ("Payment couldn't start. Please try again in a moment."). Paystack uses it to refuse a coupon on a subscription.
