# POS-118 existing catalog choice repair

Scope: exact tenant, branch, authenticated POS-118 device, dine-in and eight existing noodle products. Owner approved flat noodle extra +10 THB per portion; first selected portion is included; other extra portions are not priced until configured. Existing recipes (1 gram per portion), native Choice options and atomic create/replace stock logic are reused. Mixed bills preserve trusted base-price snapshots for plain items so the existing all-line snapshot rule does not block subsequent edits; no modifier stock changes for plain items. No new database, schema migration, payment/print workflow changes, historical edits or billing changes.

Protected source change: sales route (server-scoped selection validation) and sales module (existing picker/catalog price). Only these exact candidate source fingerprints are refreshed, not other baseline entries or checks. This is a source candidate, NOT physical printer, kitchen or terminal certification.

Tests: local node choice tests cover scope, base/special price, configured extra, unconfigured/tampered price rejection, selected stock quantities and display calculation. Standard CI must pass for the exact candidate; review must verify the authenticated scope and the database's existing atomic contract. No live test orders.

Release order: deploy reviewed code normally with no catalog records activated. Confirm exact deployment and unchanged production catalog; then run the reviewed data-only SQL once for the exact existing branch. No new Supabase project. Existing records/stock are preserved; stop on scope/configuration mismatch. Check count and pricing by read-only queries. On-premises UAT remains unverified until the physical staff actually test.

Rollback: before activation, roll back the code normally. After activation, do not delete or modify historical orders; stop new orders for the scoped branch and resolve open Choice bills using normal pay/cancel before disabling groups and reverting code. Other branches are unchanged. Existing native Choice group controls may expose entries in the branch catalog; other channels/extra ingredient pricing are not released by this change.
