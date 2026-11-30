---
"@dashcommerce/core": patch
---

Counter sale: when no customer email was entered, the seller's account email stands in for the payment provider. If the provider refuses that address (Paystack refuses a dev sign-in's `dev@emdash.local`, for example), the counter now says "Enter the customer's email to take this payment." (a 400) instead of passing on the provider's error as a 502. Any other refusal, and any refusal of an email the seller typed in, is shown as before. Nothing is left held either way.
