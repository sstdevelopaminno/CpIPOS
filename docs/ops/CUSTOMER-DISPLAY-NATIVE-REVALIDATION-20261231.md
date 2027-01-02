# Customer Display V2 native response revalidation (Phase 1)

Owner scope approval, 2026-12-31 ICT: optimize the native Customer Display V2 response only on a separate branch. Keep the existing 1-second healthy poll, wake, authentication, entitlement, device scope and all sales/payment/printing behavior. No merge or production deploy before required CI and relevant physical-display UAT. No Preview deployment.

Source checkpoint: main `4b0a853b8da909b2e54f2ff90a009e6f38573cbd`, verified READY Production at audit. The protected native-state route and native display component had their existing manifest hashes independently matched before edits. Only these two affected hashes in the existing customer-display baseline are revised for review; original manifest provenance is unchanged.

## Contract

- Every request still passes the existing session, permission and feature checks and reads the authoritative scoped state and verified branding. The explicit client tag is only a bandwidth optimization, never authorization.
- The tag hashes the exact serialized success envelope and authenticated tenant, branch, session and channel. No HTTP/public caching: private, no-store, with a complete response for legacy callers, changes, forced refresh or stale reads. A matching opt-in request receives a small explicit success marker.
- Per-mount in-memory validator: no persistence, no cross-mount sharing. It rejects unexpected/mismatched markers and clears its validator on failures, stale reads, auth/device errors and teardown. The normal freshness, paid-expiry, orientation, stale-cart and wake logic still runs for every confirmed response.
- No DB/schema, entitlement, checkout, order/payment, stock, printer, claim/ACK or native binary changes. Native Windows/Android use the same existing Web display surface; physical behavior must be verified independently.

## Verification gates

- Local source snapshot verified against original protected blob IDs; five isolated runtime protocol test cases passed using Node's test runner with only test-runner imports adapted. This is not full-repository TypeScript/lint/CI or physical UAT.
- Required: full CI including typecheck, lint, Vitest, package/print baseline and production build; independent review. Do not bypass a failing baseline or refresh unrelated fingerprints.
- Physical UAT on authorized test terminals: Core checkout cash/transfer/QR, paid-to-idle expiration, CUSTOM Recycling lease expiry and RetailWholesale display where entitled; Android/Windows secondary monitor, WebView reconnect/focus, orientation/branding changes, session revocation, no secondary display, separate tenant/branch/device contexts. Compare identical workload against baseline; verify no stale payment or cross-scope content and no worse display-update latency. Verify POS-118 physical print and cash drawer remain unchanged as applicable.
- Before/after: compare same-window native-state outbound bytes per successful poll, response size, number of full vs unchanged responses, function CPU, error/timeout rate and update latency. Until measured after approved deployment, savings are estimates only.
- Rollback: stop rollout if scope, stale-display, latency or errors regress; revert only the Phase 1 commit / redeploy the last known-good exact runtime SHA after approval. Do not roll back any transaction or mutate live database.
