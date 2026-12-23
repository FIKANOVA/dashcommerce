---
"@dashcommerce/core": minor
---

Pay a vendor an exact amount for an item. A product or a variant can now have a **vendor price**: the vendor is paid that for each one sold and the shop keeps the rest, so a coupon comes out of the shop's part. Items without one still pay by percentage. A new **Payment fee %** setting (Settings, Multi-vendor) refuses a coupon that would leave the shop less than its payment provider charges. The order page now lists what each seller was paid and what the shop kept.

An existing store adds a JSON field `vendor_prices` with the widget `dashcommerce:vendor-price-map` to its products collection to use it on products. Variants need nothing.
