# CpiPOS Mobile Counter — pilot

Standalone mobile sales UI, initially for SUPHALAK 1985 branch 001. No production activation or database changes in this branch.

## Integration gates
- Verify existing login flow, authenticated tenant/branch membership, cashier permission and counter/shift ownership server-side.
- Enable per tenant and branch using a server-side allowlist of verified IDs; default deny. Never use display names as authorization.
- Reuse existing sales transaction, retail/wholesale price and unit rules, stock locking, receipt numbering and payment verification. Do not implement a second sales engine.
- Use server-generated/validated totals and idempotency keys; concurrent sale and retry tests required.
- No catalog, cost, stock adjustment or administration mutation endpoints in this client.
- Separate deployment/subdomain; main POS and cash drawer unchanged.
- Camera scanning over HTTPS, HID scanner, Android/iOS physical testing; printer compatibility must be verified.
- Preview below is local-only, synthetic data, no login credentials or production payment submission.

Open prototype.html in a browser for UI exploration. Do not deploy it as a live cashier.
