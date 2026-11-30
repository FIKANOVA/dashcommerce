---
"@dashcommerce/core": minor
---

Admin → Shipping warns about two set-up mistakes. When a country appears only in zones limited to some counties, areas or postcodes, with no country-wide zone and no "everywhere" zone, it says "Shoppers elsewhere in {country} see no shipping options." with an "Add a country-wide zone" button that opens a new zone for that country. When two enabled methods in one zone have the same name (ignoring case), it says "Two methods in this zone are called '{name}'; shoppers can't tell them apart." Nothing about checkout changes.
