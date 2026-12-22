# Suphalak product-management search (2026-12-22)

Owner approved improved search and merge/deployment after CI and independent review for tenant ending 4b81e, branches 001 and 002 only.
Read-only inventory evidence: 1,262 active items in 001, 125 in 002. Other tenants retain their current behavior.

- Search is scoped from the authenticated tenant and authorized selected branch on the stock page (including existing delegated branch selection).
- Index the already-loaded branch products in memory; all typed terms must match, independent of order. Exact SKU first, then exact name, prefix, contiguous name, all name terms, category or partial SKU. Preserve leading zeros and distinguish numeric sizes; avoid typo guessing.
- Keep existing category, advanced filter, batch lookup, pagination and server permissions. Clear row selections when typing a new scoped query. Phone-stock uses the same matcher and its existing 30-result limit.
- No database migration/data change, new query, cashier change, entitlement change, or Preview deployment.
- UAT: sign in as owner on both branches, including authorized delegated 002; type partial Thai name, reversed words, size, complete SKU and partial barcode; verify filters, clear, batch lookup and branch isolation. Check mobile/tablet on-site and confirm no product or stock edits from search. Roll back by reverting the scoped commit and redeploying tested main.
