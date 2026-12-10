---
"@dashcommerce/core": patch
---

Editors can open the admin pages again. Admin routes that Editors use now declare EmDash's `plugins:read` permission, so EmDash no longer refuses them with "Insufficient permissions". Refunds, payment settings, vendor payouts (now including the marketplace switch and the platform fee in Settings), subscription changes and stock stay with Admins.
