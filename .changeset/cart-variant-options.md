---
"@dashcommerce/core": patch
---

Shoppers now see which variant they are buying before they pay. Two sizes of one product used to look the same in the cart, the cart drawer and the checkout summary; each line now reads "Logo tee (Size: M, Colour: Black)", as it already did on orders. The abandoned-cart, review-request and subscription emails, the line names sent to the payment provider, the "can't be shipped to that location" message and the cart buttons' screen-reader labels say so too. Cart lines from the cart routes carry `attributes` and `sku`. Carts saved before this release are filled in from the variant when they are next read, and so is an order whose checkout started before the release and was paid after it.
