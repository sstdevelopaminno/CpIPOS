# Windows camera reset and mobile inventory release — 2026-12-14

Owner reported testing passed and authorized official installer publication in the follow-up conversation. The previously requested physical checklist covered existing login, native reset button, reset, camera consent, barcode scanning and existing printer operation. This is owner-reported acceptance, not independent measurement or a claim of 30-print latency certification.

## Scope
- Native WebView2 Web POS only: MainForm.cs (old blob 957041ff588f44f5fa67f4a883b35eaa4b3bde4a, new blob 1e3ec106fb59cc94e5898d8c2893aaf50739cb6d). Static diff adds a local menu and camera-only permission reset to Default for the fixed HTTPS origin. No print bridge, queue, customer display, storage or payment code changed.
- Windows build #50 passed for source 3157011fc9a230f4769a9f9535c82d67d915c89e, artifact ID 16745155989, archive digest sha256:7c425c152b66b6c1d7c4818fd5079730d9804012418c8e7f369574eacfe12326.
- CI #5132 failed solely at the intentional MainForm source fingerprint; prior typecheck, lint, tests, schema drift and synthetic PostgreSQL passed. Auth boundary #507 passed. Refresh only that reviewed fingerprint, retain all other locks. Final CI required.
- Mobile stock: no default result list, blank query no false not-found warning; nonblank search/scan and existing selection/actions preserved.

## Release and rollback
Use exact Windows artifact #50 only, separate Web POS release, not the unrelated Desktop 0.3.3 channel. Publish only after final main CI passes and Windows source tree matches the tested commit. Do not overwrite older assets or assert Authenticode signing or hardware coverage not evidenced. Roll back by reinstalling previous verified Web POS installer or reverting the focused change; retain WebView profile and merchant records. Web release uses existing production project and rollback checkpoint #735. No data migrations. Codex unavailable due to quota; static diff reviewed, not independent Codex certification.
