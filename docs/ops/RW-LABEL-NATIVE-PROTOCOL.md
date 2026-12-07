# Dedicated RW label printing — protocol candidate
Status: isolated source contract only. No live job can be enqueued through this module.
The existing receipt router, claim API and native transports are receipt-only: 58/80mm media, receipt tail and content-height behavior. Never put custom labels into that queue without a dedicated claim fence.
## Contract
- A label-only binding must match authenticated tenant, branch, POS device, explicitly selected printer, and enrolled agent.
- Server-side media profile defines ordered paper width/height in mm, DPI and media kind (gap, black mark, sheet); UI dimensions must match exactly.
- Agent must advertise the exact label protocol and platform-specific transport, explicitly support the selected printer and have a fresh heartbeat.
- Each sheet is a separate payload with one fixed-size HTML sheet, no browser controls, preview zoom, receipt tail, or fallback.
- Request/page identity is stable; a payload digest detects changed replay. Durable atomic batch registry must compare a full request digest before any enqueue, including printer, full ordered products/copies and settings. Partial unknown physical results require operator review.
## Required next integration (not implemented)
1. Add dedicated purpose, scoped owner/manager settings, media profile and agent capability registry. Do not reuse receipt roles or trust client-provided capability/HTML.
2. Implement atomic batch enqueue, server-side product lookup in authenticated branch, unique request and sheet identities, exact replay, subscription and inventory feature checks.
3. Fence claim atomically before lease: dedicated label protocol + explicit agent/printer/tenant/branch/device. Older agents must not claim. No receipt normalizer/tail or text fallback.
4. Windows custom media spooler: fixed media width/height, scale 1, zero margins, no auto-size, no fallback printer. Android requires verified label printer protocol (not ESC/POS receipt feed/cut). Validate device model, gap/mark calibration and physical DPI.
5. Physical acceptance: 40x30, 50x30, two-across 104x30, sheet A4 portrait/landscape where driver supports it; scan leading zeros and long code; 1/2/5/36/37 labels, partial last sheet, unknown ACK, concurrent replay. Keep receipt 58/80mm regression unchanged.
No migration or production activation until supported device and exact-HEAD acceptance.
