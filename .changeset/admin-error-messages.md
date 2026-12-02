---
"@dashcommerce/core": patch
"@dashcommerce/paystack": patch
---

Failed admin actions now show the server's reason (for example why a payment provider refused a refund or a subscription change) instead of "Request failed with 409". Paystack subscriptions no longer offer "Keep subscription": Paystack refuses to re-enable a subscription once it's set not to renew.
