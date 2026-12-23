---
"@dashcommerce/core": minor
---

Import products from an Excel or CSV sheet. The new **Import products** page checks up to 200 rows, shows every price before and after, and saves the good rows as drafts, so nothing changes in the store until you publish. Choose a vendor and a markup, and it works out the shop price and the vendor price from the vendor's list price. Uploading the same sheet again updates products by SKU and never makes duplicates.

Needs EmDash 1.1 or later. On EmDash 1.x the plugin now asks for two more permissions, `content:revisions:read` and `taxonomies:write`; EmDash may ask you to approve them when you update.
