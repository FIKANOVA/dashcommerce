---
"@dashcommerce/paystack": patch
---

Show Paystack's own reason when it declines a charge. Paystack answers a declined M-PESA prompt with the headline "Charge attempted" and the reason in `data.message` (for example "Please use the test mobile money number since you are doing a test transaction"); the error now carries that reason.
