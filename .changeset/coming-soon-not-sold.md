---
"@dashcommerce/core": patch
---

Core now refuses to sell a product whose `coming_soon` field is on. Until now only the storefront read the field, so a direct request could still add the product to a cart and pay for it. Adding it to a cart, checking out a cart that already holds it (hosted or embedded) and selling it at the counter all answer 409, and the counter's product list leaves it out. A grouped product is refused while any of its children is coming soon. Running subscriptions keep renewing, and products without the field sell as before.
