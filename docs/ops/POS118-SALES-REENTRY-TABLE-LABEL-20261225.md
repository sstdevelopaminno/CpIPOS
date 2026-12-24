# POS118 sales re-entry and table label candidate — 2026-12-25 ICT

Scope requested: reported POS-START-DRAFT / lengthy Kitchen→Sales return on
POS-118 (Ramkhamhaeng 118), and inconsistent displayed table numbers between
table management, cashier, kitchen tickets and receipt history.
Base: main 8689f1b2c81bd214c423bbe5e76abc21740ca5e2 (#855).

The existing order/session/table identifiers and printed QR links remain
unchanged. POS-118 re-entry still requires a freshly authorized current
session, open shift, exact station/tenant/branch and sales-mode grant. It
uses existing same-scope local draft selection only as **presentation** input:
resume a granted dine-in mode, immediately request the server-scoped table
list, and expose the existing bounded table-browser loading/retry UI.
A missing, conflicting or revoked grant is never bypassed. Real incompatible
drafts still require review. Queue-only state may coexist with an authorized
mode without deleting or altering either queue. The normal poll cadence is
unchanged. No local draft is deliberately discarded to dismiss the gate.

For the POS118 restaurant tenant/branch only, human-facing labels use the
existing configured zone numbering (e.g. internal 17 in Front -> visible
12 · หน้าร้าน; internal 11 -> visible 6). Cashier labels, kitchen display,
receipt history and new kitchen print payloads agree when the table is
resolved. The additional read for kitchen prints is scoped, parallel with
routing, and bounded at 1.5s. If the table no longer exists or the lookup
fails, preserve the original ticket snapshot rather than guess or drop a
confirmed print. Previously queued jobs keep their original immutable payload.
No retransmit or physical print replay. No database migration/write, entitlement
change, payment/stock/price logic change, printer geometry or native binary
change; Android tablet and Windows POS consuming the web UI need physical UAT.

Protected candidate changes: sales module (presentation and re-entry only),
receipt history route (scoped table lookup and display), routed print service
(table presentation only). Update only matching fingerprints in core/shared
and print-critical manifests; new direct table-label print dependencies are
covered in print-critical. Source fingerprint approval is not hardware
certification. Preserve all baseline provenance and gates.
Required before merge: exact-head CI and peer review; physical operator
UAT with real station on controlled test orders, multi-branch regression,
print job/queue timing and no duplicate print. Rollback is exact previous
verified deployment; never roll back or edit sales records. No Preview deploy.
