---
"@dashcommerce/starter": patch
---

The product page's JSON-LD offer uses the same currency and amount the page shows (the shopper's currency, or the shop's default before there is a cart). Before, it always used the product's first listed price, so search engines saw a price that didn't match the page. A product with no price in that currency gets no offer.
