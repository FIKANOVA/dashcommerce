---
"@dashcommerce/core": patch
---

Index refunds by `refundRequestId`. Every admin refund looks up its request id first, and EmDash refuses a query on a field the collection doesn't index, so refunds failed with "Cannot query on non-indexed field 'refundRequestId'". The test harness now refuses such queries too.
