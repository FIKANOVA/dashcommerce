---
"@dashcommerce/lite": patch
---

Lite now refuses to sell a product whose `coming_soon` field is on. Until now nothing in Lite read the field, so a direct request could still add the product to a cart and pay for it. Adding it to a cart and changing its quantity answer `COMING_SOON`, and checking out a cart that already holds it answers `CART_INVALID` with `COMING_SOON` on its line. A payment already started still becomes an order, and products without the field sell as before.
