---
"@dashcommerce/core": patch
---

The Stock page, the counter's product list and the storefront's sold-out badges now read core's live stock (`stock_levels`, from #151) instead of the fork's ledger-based count. Setting stock on the Stock page uses core's `admin/stock/set` (Editors and up, as in core). Publishing a new Stock quantity resets live stock the next time it is read, as in core, rather than in a publish hook. A partial refund with "Restock items" and no chosen lines is no longer refused: it leaves stock alone, as in core. The Stock list and the stock-only drafts check stay Admin-only.
