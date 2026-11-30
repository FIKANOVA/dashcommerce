---
"@dashcommerce/core": patch
---

Hosted checkout: each shipping option is one compact row (radio, name, price), so ten or more options fit on a phone. The option rows are built in the browser and so never picked up the form's scoped styles; that is why the radio, name and price stacked on three lines. They are now styled through `:global()` under the options list. A zero price reads "Free", the list is a labelled radio group, and a local pickup's details (where, when, directions) show right under the chosen pickup option instead of below the whole list.
