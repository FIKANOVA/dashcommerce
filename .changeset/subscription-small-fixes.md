---
"@dashcommerce/core": patch
"@dashcommerce/paystack": patch
---

- The admin and the customer portal name a subscription's period properly: "/ 3 months" (was "/ 3 month"), "/ month" (was "/ 1 month"), "every 3 months".
- Paystack's subscription refusals (free trial, an interval Paystack can't bill, more than one subscription, a vendor split) now tell the shopper why, with a 409, instead of "Payment couldn't start".
