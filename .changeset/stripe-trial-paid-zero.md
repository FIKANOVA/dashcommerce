---
"@dashcommerce/core": patch
---

A Stripe free-trial checkout that collected a card creates its order for 0 too. Stripe reports such a session as `paid` with an amount of 0, not `no_payment_required`, so the trial order kept the full total and went on hold.
