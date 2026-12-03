---
"@dashcommerce/core": patch
---

Show what a subscription actually renews at. Each subscription now records `renewalAmount`: everything a period charges, including tax and shipping (Stripe: the sum of its recurring items; other providers: the plan amount). The admin subscription list, past-due widget, customer page and customer portal show it instead of the product price alone. Older rows fall back to price × quantity until their next update. MRR still counts item prices only.
