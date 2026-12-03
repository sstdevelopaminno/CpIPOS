# P0.8.8 — independent review request & hardware acceptance dossier
Decision: NO-GO. This is the implementation agent's source inspection, not an independent approval.
## Verified checkpoint
- PR #670 prior exact head 250038ada9cf4b44cb9cd4eb8ace04d47b433600, draft, mergeable, 22 ahead / 0 behind production base, 44 paths in comparison. No review submissions at inspection.
- CI 47138910850: typecheck, lint, application test, CpiPOS-001 schema drift passed; PostgreSQL failed on scale-bearing tender amount bigint cast; release preflight 33 pass/1 fail (new uncovered print source), build skipped.
- Production a73d463e2d84b548fbd0a2041401c595135d38bd / dpl_J7CPS2gBqTh4W16XiYLzYS4Y3h6S READY. Optical #669 head 2808a34e53f17fa58a391e2c5d84e8f3c0531245 unchanged.
- Baseline fingerprints: core 15, shared 14, custom 13, policy 8, display 30, print 138; 218 entries with overlap, zero drift. Unlisted new sources: rw-committed-receipt.ts blob e0de28a2e45363c0081beb3f1b4c81b209f53c29; rw-document-queue-candidate.ts blob 7002e82dcf518d314040743bf02a26b0211271b2. No manifest changes. This is not hardware regression evidence.
## Review findings / required disposition
| ID | Severity | Finding | Required closure |
|---|---|---|---|
| R01 | P0 | SQL writer and foundation are disposable-only; test grants not production authorization | Actual reviewed migration, locked transaction authorization, no direct fallback |
| R02 | P0 | Writer checks fresh session but lacks race-safe revocation and writer/purge lock protocol | Design locks with real lifecycle functions; multi-connection revocation and purge tests |
| R03 | P0 | Existing INET callback not independently verified in inspected code; synthetic evidence only | Provider specification, authentic inquiry/notification and recovery |
| R04 | P0 | API always denies; lab holds request ID in memory only | Authoritative quote, real authorized writer, durable request recovery |
| R05 | P0 | No durable queue/claim/reprint integration; two uncovered print source paths | Review scope, physical UAT, approved fingerprints, build |
| R06 | P0 | Tax issue test only; GL proposal only, finance v2 tax gate unchanged | Legal issuance/corrections, balanced journal and actual posting/reversal with unique source |
| R07 | P0 | Archive hold is tenant-wide and temporary; export/restore missing | Scoped archive manifest and verified restore, retention/IT/legal approval |
| R08 | P0 | Finance exact-minor conversion failed with scale-bearing numeric | New exact JSON numeric helper rejects fractional/negative/overflow/non-number; exact-head CI required |
| R09 | P0 | No actual device evidence or isolated data plane authorized | Physical operator UAT on approved fixtures only, no new paid project and no live customer writes |
Independent reviewer should check all changed files, confirm security and regression findings with exact SHA, not approve based solely on this report. Request Codex code/security review on new head separately. No fabricated human reviewer or UAT result.
## Hardware acceptance protocol
See docs/rw-device-uat-checklist.md. Record exact SHA, device/OS/app/driver/transport, paper width and actual printable width/offset, firmware, scoped test tenant and operator, timestamp, expected vs observed, sample size and redacted evidence. Do not change production flags, route or device settings without separate authorization. No fake sales, inventory, live jobs, provider calls, emails or tax docs. Existing production-only validation must be separately authorized and is not a substitute for isolated end-to-end test.
- Windows native 58/80, Android Bluetooth/USB/LAN (where supported), Web/PWA 58/80 and A4/A5, scanner, drawer, display, reconnect/offline/paper out, unknown ACK, repeated request, multi-terminal isolation; CORE/OPTICAL/RECYCLING separate.
- 30 controlled warm prints per applicable combination, p50/p95/max, failure/duplicate counts and 30–60 minute soak. p95 UI feedback <=100ms, claim <=500ms, paper start <=2s where supported, verified Windows warm target <=1s. Physical paper start distinct from ACK. All measurements NOT_RUN; no device access or authorized isolated deployment in this turn.
## Decision
NO-GO until exact-head CI/build and review, real integration and physical evidence. Do not mark draft ready, merge/deploy, update locked manifests or install database candidates. If release later authorized, retain verified #668 checkpoint and never reverse financial data for deployment rollback.
