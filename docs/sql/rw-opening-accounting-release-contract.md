# RW opening accounting release contract — DRAFT, not a migration

## Current boundary

Quantity-only opening establishes physical stock, not a purchase or accounting entry. Cost resolution changes carrying cost and releases the existing valuation quarantine. It does not post an opening GL journal. The read-only status uses immutable opening quantity and cost resolution, not subsequent stock levels. Known value is a partial amount if any recorded opening is pending; a total is absent until all recorded openings are valued. Even a complete valuation is not a complete manifest or reconciled GL.

## Required accounting decisions and implementation

- Obtain an approved cutover date, reconciled opening-count manifest (including any zero-count and excluded items), verified source valuation and branch/accounting approval. Reconcile any inventory balances already carried in the GL; never double post.
- Finance must approve the actual tenant chart account IDs, accounting period and offset treatment. Do not infer that every opening requires equity, create supplier bills, invent VAT/AP, or use a sales/expense document to force a journal through the current document-kind constraints.
- Implement a dedicated opening accounting document/event and immutable source-to-journal links via a separately reviewed migration. Bind tenant, branch, opening and resolution request IDs, actor, independent approval, cutover date, account IDs, exact minor units, and source hash. Reject stale/locked period or scope changes. Use a transaction lock shared with period closure and stock valuation transitions.
- Post only the approved difference after comparing source balances with the existing GL; if no new journal is needed, retain independently verified existing journal evidence. Require exact account, debit/credit, source and amount matching, not just balanced totals. Keep historic sales, COGS, VAT, cash, and stock movements unchanged.
- Define and test the accounting boundary before enabling sales of newly valued items: if opening GL must precede sale/COGS, cost resolution alone must not release accounting quarantine. Test rollback, concurrent posting/resolution/period lock, replay, mismatched journals, no duplicate GL or stock effects, same-tenant other branch and cross-tenant denial.
- Require complete manifest reconciliation, authoritative report coverage, independent review, migration readiness and separately controlled branch activation. No live data, chart mapping or production flag is authorized by this candidate.

## Current reconciliation status

The candidate returns exact minor-unit strings for known and complete recorded opening values. It always returns opening_gl_reconciled=false because the canonical GL linkage is not implemented. Empty or partially valued ledgers must never appear financially closed. The existing opening_valuation_complete signal refers only to recorded openings, not all intended stock or canonical GL.

## Disposable canonical journal matcher

A read-only candidate checks an individual recorded opening against a dedicated canonical document and journal with exact approved account IDs, opening/resolution IDs, cutover date, evidence reference, prior amount and signed delta. Its synthetic fixture uses the Finance V2 tables. A match is not independent verification of the supplied prior GL baseline, and does not authorize posting, release sales quarantine or set branch accounting closure. Zero-difference evidence and the canonical writer remain open.

## Disposable posting writer candidate

The writer consumes an immutable, fixture-owner-installed approved baseline, not arbitrary browser-supplied account IDs or prior amounts. It requires a scoped accountant distinct from the opening/cost actor, locks the catalog and existing open period row, posts only the signed difference, and verifies exact journal evidence before returning. A zero-difference baseline remains blocked. This candidate has no production approval ingestion, source-hash verification, period-close concurrency evidence, or branch accounting closure. Do not apply to live databases or release inventory quarantine on this basis.

## Concurrent writer rehearsal

The separate loopback-only opening concurrency fixture now exercises the actual posting function with committed synthetic data, explicit rollback, close-first denial, post-first period row blocking, and simultaneous replay. It checks actual blocker PIDs, exact journal totals and unchanged stock. Zero-difference is intentionally rejected even with a pre-existing journal until independently approved prior-balance allocation evidence exists. No canonical zero-difference closure or production period API is implemented.

## Docker fixture identity

PostgreSQL behind the local Docker port mapping may report a container address rather than the client's loopback endpoint. The shell runners retain their loopback client-target checks. The posting candidate additionally requires one of the two explicit disposable database names, a non-null server address, and the exact database-owner-installed disposable marker at both installation and invocation. The marker is not installed by a migration or a runtime API. This replaces the incompatible server-IP equality test; it does not authorize production or weaken actor/accounting checks.

## Dedicated existing-journal zero-difference candidate

A fixture-approved source can now attest zero difference only for a dedicated canonical prior journal with exact scoped document, opening/resolution IDs, amount, accounts, cutover, independent accountant and evidence. A source journal is unique across attestations. The writer records immutable verification, not a new journal or stock movement; replays recheck the source. Unverified, conflicting, pooled or partial prior sources remain blocked. The fixture is not a real-world prior-balance verification or production approval workflow, and branch closure remains false until manifest and all accounting evidence are independently reconciled.

## Separate quantity-only release boundary

Quantity-only activation does not authorize valuation or GL. The cost resolution branch flag defaults false and is checked at the HTTP route, the authoritative SQL RPC before and after the branch lock, and the private resolution-ledger insert. The UI exposes only quantity posting when that flag is off. Pending stock remains quarantined. The test fixtures explicitly opt into cost resolution; production must not do so until independently approved accounting readiness. A numeric amount outside the safe minor-unit range is rejected before cost mutation. Full GL closure is not a prerequisite for a quantity-only release, but source manifest verification, pending-stock consumer audit, independent review and migration rehearsal remain release gates.

## Customer portal pending stock projection

Captured the production customer_portal_products_v2 and its authorization helper read-only. The disposable replacement preserves the existing return contract, owner/manager authorization and empty search_path, and forces available_quantity to zero for pending-cost product metadata or unresolved scoped opening ledger evidence. Physical quantities are unchanged and remain visible through the appropriate stock workspace; this does not add a physical_quantity field to the existing portal RPC. The rollback fixture uses synthetic auth.uid and exercises actual captured authorization/projection, ACL, pending, resolved and cross-tenant cases. Real portal UI and production-equivalent migration rehearsal remain required. No live installation.

## Approved source snapshot boundary

Before activation, a privileged release operator must insert the canonical source snapshot only after checking the separately approved SHA-256, exact tenant/branch, 743 SKU and 7,523 mixed-unit count, and verifying no existing openings. No customer manifest is stored in Git. New opening RPC and private opening ledger validation require exact JSONB equality for the locked product identity, SKU, name, sell unit and original count source against that immutable-to-runtime snapshot. Missing approval, changed source or newly added SKU fail closed. The runtime role may read but cannot insert/update/delete/truncate the approved snapshot. Replays of already committed identical requests remain non-mutating. Privileged admin operations are outside the runtime boundary and must remain separately controlled. Recheck entire live hash before activation and each batch; per-row enforcement does not mean the entire live catalog cannot change. No real manifest or flags are installed in this draft.
