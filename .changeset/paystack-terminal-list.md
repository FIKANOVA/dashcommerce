---
"@dashcommerce/paystack": patch
---

The counter can list Paystack terminals again. Paystack's live API refuses the documented `per_page` parameter ("per_page" must be a string), so the terminal list now asks with `perPage`, as Paystack's other list endpoints do.
