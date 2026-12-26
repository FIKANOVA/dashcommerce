---
"@dashcommerce/core": minor
---

Vendors can charge different delivery fees for different places. A shipping rule for one country can now list counties, states or provinces, and areas inside them, each with its own fee; the rule's own fee covers everywhere else, or nowhere else when it is left empty. Checkout works the fee out from the shopper's address and asks for their region when a seller in the cart needs it. The order records the place each fee was charged for. Admins on the Vendors page, and vendors on their settings page, can add places one at a time or paste a list from a spreadsheet. Rules that only name countries work as before.

While the address is being changed, the order summary stops showing the old place's delivery fee. If the town typed at payment changes a delivery fee, hosted checkout now shows the new fee and waits for the shopper to press the button again.
