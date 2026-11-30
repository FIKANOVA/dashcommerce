---
"@dashcommerce/core": patch
---

Checkout order summary: when the shopper changes the country, county or region, area or postcode in the hosted checkout form, the summary no longer shows the old shipping price, tax lines and total. It reads "Shipping: Choose an option" with the total pending until new rates are chosen. `HostedCheckoutForm` sends a `dashcommerce:shipping-pending` event on a location change and marks its `dashcommerce:cart-updated` event with `shippingChosen: true` once an option is saved; `CheckoutSidebar` listens for both. Choosing an option in the summary's own picker also clears the pending state.
