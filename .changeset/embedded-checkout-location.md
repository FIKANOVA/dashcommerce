---
"@dashcommerce/core": patch
"@dashcommerce/starter": patch
---

The embedded (Stripe Elements) checkout asks where it ships like the hosted form does: a list of the countries the shop ships to, the county or region a zone names (with "Elsewhere"), and the area (with "Somewhere else"). Each choice re-quotes shipping, so a Nairobi City address gets the Nairobi rate. "Continue to payment" now needs a shipping option for a physical cart, and the order summary no longer overlaps the fields at tablet widths. The picker is exported as `@dashcommerce/core/astro/location-picker` for other storefronts. In the admin, an order's "Ship to" line names the region ("Nairobi City", not "30").
