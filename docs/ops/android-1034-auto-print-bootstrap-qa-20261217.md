# Android Print Agent session bootstrap (controlled 1.0.34 QA)

Owner request 2026-12-17: customers should use normal POS login and Bluetooth printer setup, without IT or MDM pairing for print connectivity. Pilot physical device: POS-118 / branch 002, GLPrinter PHOMARK JHP-A1 (existing configuration); not a hardcoded production scope.

## Protected change scope
- Authenticated POS-session bootstrap, Android lifecycle/wake and cookie allowlist, existing Bluetooth/GLPrinter finishing carried into versionCode 43 only, Android printer-settings error feedback.
- No Windows/browser print worker, routing, job claim/ACK protocol, spool replay, receipt geometry, payment, stock, package entitlement, database migration or production customer configuration changes.
- First-time session binding checks live device tenant/branch, registered device ID, active/unlocked terminal and existing native/MDM install identity; it never writes `android_mdm_install_id`, device enrollments or MDM trust. User session cookies are sent only to the exact HTTPS bootstrap URL, not to arbitrary hosts, redirects or jobs. Cached agent credentials are not usable by a different POS login in this pilot.
- Existing legacy bootstrap mode stays unchanged; new pilot uses distinct `/api/android-pos/print-agent/session-bootstrap` path and never silently falls back when an old server has not deployed it. Existing Windows and browser keys are not rotated. In session mode, key rotation is conditionally scoped to the still-active agent and unchanged device binding; concurrent insert conflicts do not rotate the winner's key. Bluetooth serial connection is recreated for each legitimate job by existing transport. Unknown physical spool must not be replayed.
- QA build 1.0.34 code 43, artifact-only signed workflow; no update feed, stable APK version, publication or automatic customer rollout change.

## Gates and rollback
1. Mocked API scope/lock/conflict/credentials tests and native cookie helper/GLPrinter compatibility unit tests.
2. Independent code + security review, including first registration, logout/login and concurrent registry changes.
3. Controlled integration test environment and signed APK: no MDM enrollment, normal login, select existing printer, test paper, dine-in/takeaway, Bluetooth disconnect/reconnect, app restart, different device session, denied inactive/locked terminal. Test Windows/browser and relevant Core/CUSTOM with no real financial records.
4. Record exact SHA, APK certificate, test outcome and physical paper confirmation. Protected baseline fingerprints remain unchanged until review/UAT permits an explicit scoped revision; do not bypass the guard. No production merge/deploy or rollout before these gates.
5. Rollback: keep current production web deployment and existing APK channel unchanged; stop pilot and retain prior installed version/channel as allowed by signed Android update policy. No DB rollback or replay of print jobs.
