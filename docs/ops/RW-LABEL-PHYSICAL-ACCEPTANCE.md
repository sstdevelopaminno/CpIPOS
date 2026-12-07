# RW label physical acceptance — local rehearsal only
Do not install the candidate in a customer runtime or publish a release from this PR.
A successful spool ACK means acceptance by the spooler, not physical print or scan.
## Station enrollment evidence
Record exact label printer manufacturer/model, firmware, driver, connection, installed spool name (Windows), supported native label language/SDK (Android), DPI, calibrated gap/black mark/sheet and ordered width/height. Do not infer Android label commands from receipt printer support. A verified dedicated binding is required before an agent may claim.
Windows custom media helper must be invoked only on a dedicated STA WebView with network/file/script access disabled and one validated sheet. Check driver default/effective DPI and media, scale 1, zero margins and no fallback. Android raster is not a printer protocol; no Bluetooth write until model-specific transport is verified.
## Acceptance matrix
- 40x30 and 50x30 single label; 104x30 two-across, 5 copies => 2+2+1; A4 portrait/landscape with supported driver. Use actual media and printable area, not a screen ruler.
- Measure sheet/label geometry, margins and gaps against physical media. Inspect clipping, blank final slot, barcode quiet zones and no receipt feed/cut. Establish device-specific tolerance before acceptance.
- Scan exact SKU including leading zero, long SKU, mixed products and Thai names; compare printed counts to requested counts.
- Close/reopen dialog; status lookup by original request ID must remain read-only, scoped by requester/branch/device. Confirm spool acceptance is not labeled physical success.
- Disconnect after claim, after write and before ACK. Verify stale/unknown claims stay blocked and later batches are not released automatically. Inspect real paper and OS spool/agent log. Never resend the same physical job on uncertainty.
- Concurrent requests / claims on same agent; no interleaved media or duplicate sheets. Reconcile accepted, pending, in-flight and review-required counts. No change to receipt 58/80 baseline.
## Manual recovery
Status view classifies claims older than two minutes as requiring inspection, without resetting claim or releasing the agent. Do not clear an uncertain batch or retry merely because a request timed out or returned 404. Quiesce the station, inspect spool and actual labels, capture counts/scan evidence; a durable audited operator reconciliation and cancellation workflow is still required. Local tracking may be cleared only after all sheets are spool-accepted and operator confirms physical count/scan. This is not a durable physical acceptance record.

## Operator attestation / Windows execution candidate
The local-only PATCH route records one append-only operator attestation for a fully spool-accepted batch with exact counted labels and scan-check evidence. It does not resolve uncertain claims or provide independent physical verification. Unknown or stale claims remain quarantined; audited cancellation/reconciliation of uncertain sheets is still outstanding. `DedicatedLabelExecution` validates the exact enrolled media envelope and invokes the existing custom media spool helper once, using host-supplied isolated STA renderer and authenticated finish callback. It is not yet registered in the native polling loop; in-memory attempt protection does not replace the server claim fence or a durable station journal. Android remains raster-only until the specific label printer model and supported protocol are confirmed. No live rollout or version bump.
