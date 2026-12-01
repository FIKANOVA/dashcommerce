---
"@dashcommerce/core": patch
---

Apply a dispute that arrives before its order. Stripe can send `charge.dispute.created` seconds before `checkout.session.completed` creates the order; the dispute was logged and dropped, so the store got no alert, no Disputes card, and a later loss wasn't counted. Such a dispute is now kept for up to seven days and applied (recorded, alerted, a loss counted) once the order is created. The webhook still answers 200 for a payment with no order.
