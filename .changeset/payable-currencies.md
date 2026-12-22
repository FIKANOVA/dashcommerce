---
"@dashcommerce/core": minor
---

Shoppers are only offered currencies the shop can take payment in. The currency picker lists the currencies turned on in Settings that the payment provider takes and that at least one published product is priced in, and a new visitor never starts in a currency the provider doesn't take. `cart/currency` refuses one too. While nothing is priced, or the provider takes none of the listed currencies, the picker shows the Settings list as before.

A price of 0 now reads "Free" on product cards and pages (text key `product.free`).

Payment packages can use `providerTakesCurrency` from `@dashcommerce/core/payment-provider`.
