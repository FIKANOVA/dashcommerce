---
"@dashcommerce/core": patch
"@dashcommerce/starter": patch
---

Read a product's subscription settings whether they're written in snake_case (`interval_count`, `trial_days`) or camelCase. The demo subscription product used `interval_count`, which was dropped, so Paystack refused to create its plan ("every undefined months"). The demo catalogue now uses camelCase.
