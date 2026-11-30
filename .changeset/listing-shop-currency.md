---
"@dashcommerce/core": minor
"@dashcommerce/starter": patch
---

Product listings show prices in the shopper's currency on a first visit too. Before the shopper had a cart there was no currency cookie, so the shop, category, tag and home grids fell back to each product's first listed price (often USD, "$15.99") while the header's currency picker already said KES. New `shopperCurrency(Astro.cookies)` in `@dashcommerce/core/astro` returns the cart's currency, or the shop's default currency (the one a new cart starts in) before there is a cart. The starter's listings and product page use it, and `<ProductGrid>`, `<ProductDetails>` and the product grid and embed blocks use it when no `currency` prop is passed; `<ProductCard>` follows the cart cookie. A product with no price in that currency shows no price, as it already did once the shopper had a cart.
