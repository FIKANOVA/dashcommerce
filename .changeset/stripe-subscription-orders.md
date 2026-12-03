---
"@dashcommerce/core": patch
---

Fix Stripe subscription orders and invoices on current Stripe API versions.

- Subscription invoices are recorded again. From API version 2025-03-31 an invoice names its subscription under `parent.subscription_details`, so `invoice.paid` and `invoice.payment_failed` were ignored (no invoice rows, no renewal email, no past-due). The period now comes from the invoice's subscription lines.
- A subscription's first order can be refunded from the admin: it records the PaymentIntent that paid the first invoice as its payment reference (it was the subscription id, which Stripe refuses to refund).
- A free-trial subscription checkout creates an order for 0, so the thank-you page confirms it and stock, receipts and downloads work as for any order. Paid periods are recorded as subscription invoices.
