---
"@dashcommerce/paystack": patch
---

Let a Paystack subscription start when the shop charges tax. Core now sends the tax and shipping lines of a subscription as recurring, next to the product, and Paystack counted them as extra subscriptions ("Paystack takes one subscription per order"). Only product lines count now.
