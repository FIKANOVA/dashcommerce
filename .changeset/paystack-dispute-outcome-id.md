---
"@dashcommerce/paystack": patch
---

A Paystack dispute resolved as lost and later resolved in the shop's favour now reverses the lost-dispute refund. The second `charge.dispute.resolve` was being skipped as a repeat because the event id didn't include the outcome.
