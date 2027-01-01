# POS-118 independent noodle portions and print-only kitchen display

Source-only pilot. Owner approved beginning development on a separate branch,
not applying a production setting, merging, deploying, or modifying business data.
Verified main base: `5f934331a24898177d9d3b22a03895b6ce458cf9`.

## Scope and implementation

- Exact existing POS-118 tenant, branch, authenticated device ID and device code;
  non-retail dine-in only for independent portion controls. Seven configured
  noodle choices per eight products use the existing catalog and server price/
  stock validation. First selected portion is included; a different type starts
  at one; quantity controls are per bowl, not cart dish quantity. Maximum 24
  portions remains enforced. No pricing or stock formula changes.
- Settings → Order & Kitchen: owner/manager on that authenticated device can
  select normal KDS or print-only for the verified single active zone 002.
  Existing KDS flag and audit service are reused. The default printer must be
  configured and enabled for print-only. Switch after every open table session
  and queued order has been completed/cancelled, then reopen sales. Other
  settings, printer assignments, route rules and packages are untouched.
- Read-only Primary inspection confirmed one active zone with KDS enabled and
  an existing enabled default printer. No mutation or migration was performed.
  An open table session was observed; a live change is not appropriate now.
- Print-only suppresses the cashier kitchen popup, updates the confirm label,
  hides the kitchen progress overlay, retains bounded print observation/wakes
  and exposes an inline warning if the print is failed/unknown. It still uses
  the existing order commit, kitchen ticket/delta ledger, routed print queue,
  idempotency and ACK rules. The ledger is intentional: no second print producer
  and no automatic reprint of an unknown physical spool. KDS is unavailable for
  the disabled zone, including its previously unlocked display; this is
  branch-zone-wide (including QR tickets for that same zone), not a change to QR
  order acceptance or QR print settings. No claim of improved measured latency.
- Payment confirmation, receipts, drawer, table release, stock transactions,
  print agent and native contracts unchanged. This pilot is the Web POS path
  (including existing WebView); independent native app parity and physical
  hardware checks remain release gates, no native build requested.

## Protected-source review

The owner-approved POS-118-only presentation extension changes
`pos-sales-module.tsx` from blob `024c9aa7ba616563d09e0e9b42c6403c0705c3bc`
to `33fcfea5d8abe56fb6dc7bde442f9bc59334dfb0`. Only that entry in the
Core and print-critical manifests is revised in this draft. All original
baseline/checkpoint provenance and the gate itself remain unchanged.
This revision is not production or physical-UAT approval.

## Release gates

- Verify independent +/- including same/mixed types, edit existing cart line,
  first type removal, zero/24 portions, configured price and stock.
- Test normal and direct modes: create, edit, cancel, duplicate press, timeout/
  retry, reopen table, print only delta, cash/transfer, receipt/drawer, close
  bill; confirm KDS display disabled only for scoped zone, same-zone QR rules
  preserved; confirm physical printer routing and actual paper.
- Test other tenant/branch/device, Core and CUSTOM package regressions, Windows
  and Android regressions plus full CI/build/typecheck/lint/security gates.
- Confirm owner approval and physical POS-118 UAT before merge/production.
  Rollback: restore normal KDS in settings while idle; if runtime rollback
  is needed use verified previous deployment, never replay print jobs or undo
  business transactions. No live setting is automatically enabled by deployment.
