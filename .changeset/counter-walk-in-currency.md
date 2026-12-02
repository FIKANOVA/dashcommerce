---
"@dashcommerce/core": patch
---

Counter sale: a walk-in sale (no customer email) now gives the payment provider the shop's own email, set by an admin in Settings ("Shop email for walk-in sales"), before the seller's, so a seller whose account email the provider refuses can still sell. Still no receipt, and the order still goes to the walk-in customer. The WhatsApp share link is addressed to a Kenyan number typed the local way (07… or 01…) when the shop is in Kenya. The counter can sell in any currency turned on in Settings that the provider takes and products are priced in; the phone prompt (M-PESA) is offered only where the provider declares it (KES for Paystack).
