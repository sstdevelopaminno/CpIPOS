# POS-118 exact cash checkout hotfix — 2026-12-18 ICT

Owner approved a POS-118-only UI repair before customer handoff, with production merge only after final CI and Codex review. Scope uses the existing exact tenant/branch/device Android bridge gate. No other shop, Windows path, API, DB migration, price, tax, stock, permission, print payload or APK distribution changes.

## Evidence
- Owner video: 50.00 due, 50.00 received, 0.00 change; owner reports confirm did not respond until received amount changed to 100.00. TKO-261218-004 completed with 100.00 cash and 50.00 change. No successful exact-cash transaction observed on this branch at audit. The client and server arithmetic already allow equality; no proof of a server rejection. A silent receipt-saving guard and high-z-index previous-print portal are UI hazards, not established root causes.
- Preserve current payment API, authenticated server checks and idempotency. Exact cash shortcut fills the current due amount; it does not submit. Confirm sends displayed cash through existing validation; other devices use unchanged state. Local single-flight latch protects rapid taps; no automatic retries. Disable and label confirm while receipt saving; show feedback for the race. Suppress old progress portal during review/cash/transfer while keeping tracking alive, so it cannot intercept the next bill.
- Printer Group 192-10ms trial was unsuccessful (transport write 3.305s vs 3.364s for previous 96-row receipt, different payloads; owner saw pauses). Restored original missing preset key on the exact printer only. No printer config change in this PR. Existing auto cut, Thai raster and routes retained. Physical Bluetooth continuity remains unresolved; no unsupported hardware claim.

## Gates
Targeted source/validation tests 6/6; exact-cash 50.00 and 124.37; overpayment 100.00; insufficient/offline/in-flight; other device state; one payment path; prior portal hidden. Tests do not create actual sales. CI typecheck, lint, complete test (Core/CUSTOM/RW), schema drift, preflight, build, exact review. UAT on POS-118: takeaway and dine-in, exact cash/overpayment/insufficient, transfer, rapid repeated tap; verify one payment and one original receipt; real receipt print and printer icon. No automatic reprint. No new APK. If regressions observed, rollback deployment to eea463744b703b67697912a66a66458c984d5158 with approval; do not change transactions.

Fingerprint changes are limited to the scoped sales module and payment modal. Preserve original baseline provenance.
