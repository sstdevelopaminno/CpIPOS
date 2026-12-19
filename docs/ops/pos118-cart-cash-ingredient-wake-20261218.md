# POS-118 follow-up — 2026-12-18 ICT

Owner explicitly approved focused changes and production rollout only after exact-head CI, Auth UAT and Code Review pass. Scope: Hua noodle shop, branch Ramkhamhaeng 118 (002), POS-118, existing Android native bridge. Baseline main 573cb2093982d2d927f882fc229f434339c94432. No DB write, migration, payment business-rule or native APK changes.

## Evidence / changes
- Photo after actual DIN-261218-002: cart drawer still rendered over table browser despite empty cart. Close it on confirmed payment/reset and on return to the table picker; guard against stale drawer render. Preserve failure and unpaid checkout.
- Actual 18:12:11.326 ICT receipt queued; claimed 18:12:25.108, transport ACK 18:12:31.634; queue delay 13.782s, native 6.165s; Bluetooth connect 1.707s/write 3.360s. Drawer job claimed first, ACK 18:12:14.458. QA49 native serialized worker ignores overlapping wake burst until current tick ends. Prior two wake attempts may be coalesced while drawer owns worker. Expand bounded pending-only wake spacing to 2.5s, max 5; preserve existing 24s hard deadline, no idle cadence change, no print retry/enqueue; keep status dismissible and nonblocking. Physical latency and cutter still need measurement; ACK is not physical proof.
- Scoped cash modal adds full-width exact cash button with selected state, tablet two-column layout where width allows, reachable sticky confirm footer; exact payment validation and single-flight transaction logic unchanged. No exact-cash server rejection established. Other mode/device UI unchanged.
- Linked ingredients UI uses an ID-based device-local display preference shared by menus on POS-118. Separate reorder mode with up/down and reset; preserve every recipe ID/quantity/price/deduction and selection behavior. No tenant-wide DB persistence; no change to recipes. Gate old product responses during selection.
- Source validation: exact-source local tests 13/13 pass (cash, print status, cart/ingredient ordering); require CI build/typecheck/lint/full regression/isolated auth and review. Local file blob SHA matches connector blob. Local full clone not available. Protected core/print-critical entries updated only for three explicitly scoped files; original checkpoint preserved.
- Rollback: revert this isolated PR and its matching manifest entries in main, redeploy prior approved web runtime only if needed; no transaction replay or native changes.
- UAT on POS-118 after READY: successful dine-in/takeaway cash (exact/overpay/insufficient); after commit cart closes and correct table map visible; cash/transfer original receipt once, measure enqueue-to-claim and physical paper start/finish, verify cut; ingredient reorder on multiple products and reopen; verify no duplicate charge or print. No fake sale or shift in live DB.

Protected blobs:
- apps/backoffice-web/src/components/pos/pos-sales-module.tsx: ca19267930419f2fc8014e8a7535ccab8dc5459a
- apps/backoffice-web/src/components/pos/pos-payment-modals.tsx: d0d44d28e272b1ae6a1fabb7159ad10374ad9946
- apps/backoffice-web/src/components/pos/pos118-checkout-print-progress.tsx: be04dcf8b7df06b317780c26b10748fb4a2315cc
