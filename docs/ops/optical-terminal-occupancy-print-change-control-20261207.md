# PR #705 — Optical terminal occupancy and shift reuse change-control record (2026-12-07)

Scope: owner-requested Optical cashier recovery and concurrent shift verification. No change to printer configuration, renderer, transport, geometry, receipt data, device firmware, financial schema, or existing customer records.

## Protected source change
Only `apps/backoffice-web/src/app/api/pos/shifts/open/route.ts` has print-critical drift.
- Prior blob: `74fe4b740fc1a0941e45978f99748e2c3fe2785e` (main at 7dad431).
- Candidate blob: `b87536e296f4218ec3d7d92caadefaa41e59ca9a` (4434eef).
- Exact source comparison shows only the Optical mode and business-day guard inserted in the existing-shift reuse function. The remainder of the file, including original print invocation and error handling, is byte-identical. The guard runs before session binding; a concurrent unique-index loser cannot reuse a legacy or overdue Optical shift.
- The reused-shift response does not enqueue an original print. Newly created shift still uses the unchanged print service. Non-Optical behavior is preserved.

## Evidence
- Exact prior candidate 4434eef: CI #4937 typecheck, lint, full web test (486 files) and schema drift passed. The print-critical fingerprint gate correctly rejected the protected path; build did not run. Codex code review found no new findings.
- Optical PostgreSQL #15: disposable fixture, one frontline slot alongside idle privileged session, unique open-shift winner, tenant and device isolation, original close/payment concurrency and late-write fences passed. Auth boundary UAT #332 passed.
- New contract test explicitly checks the shared unique-conflict reuse guard and unchanged single-original-print routing. Exact final HEAD CI, build, Codex code/security review, and review-thread closure required before merge; this record is not a PASS certificate.
- Change control updates only the one reviewed file fingerprint; all other hashes, tests, prior checkpoint and print policy remain unchanged.

## Physical acceptance / rollback
Optical Windows and Android: staff enters POS-001 while idle privileged session exists; authorized test device verifies open, close, correct 58/80mm slip, no duplicate original, existing pending-bill recovery. Use controlled test fixture, not fabricated live customer sales. Record device/runtime and actual paper outcome; untested hardware remains pending. No print stress on live shop. If a regression is observed, stop rollout and use the verified prior production deployment if authorized; never revert sales records or force-close a real shift. Do not claim physical acceptance until evidence is available.
