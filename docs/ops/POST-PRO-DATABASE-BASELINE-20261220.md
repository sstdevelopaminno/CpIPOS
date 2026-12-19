# Post-Pro database baseline and controlled optimization

Scope: CpiPOS-001 (Primary), CpiPOS-Communications. Observation on 2026-12-20 ICT after the organization activated Pro. This is source-only diagnostics, not a migration, release, scheduler, or billable infrastructure change.

## Evidence and interpretation

Both projects were ACTIVE_HEALTHY and the health checks completed with no warning or critical findings. The read-only catalog sample on 2026-12-20 ICT showed:

| Signal | CpiPOS-001 | Communications |
|---|---:|---:|
| Database connections at sample (configured server max 60 each) | 23 | 7 |
| Cumulative deadlocks | 0 | 0 |
| Cumulative temporary bytes | 1,772,608,013,364 | 0 |
| Stats reset (UTC date) | 2026-05-07 | 2026-08-25 |
| Performance advisor affected instances | 21 | 0 |
| Security advisor affected instances | 30 | 32 |
| Public SECURITY DEFINER functions executable by authenticated role | 28 | 31 |
| Public SECURITY DEFINER functions executable by anon role | 0 | 0 |
| Auth-executable public SECURITY DEFINER functions missing an explicit search_path setting | 0 | 0 |

The primary temporary-byte counter is cumulative, not disk space occupied, instantaneous IOPS, or evidence of a current overload. The top two retained pg_stat_statements entries by temporary writes were catalog/metadata workloads under postgres; their current retained stats cannot explain all historical temporary bytes. A configured search_path is not proof it is safe. A callable function is not automatically exploitable: verify its authorization and expected callers. Do not export query text, customer records, tokens, or function bodies in operational reports.

## Lightweight sampling

Use `docs/sql/post-pro-baseline-readonly.sql` in the correct existing project; it reads only the current database statistics row. Export the single row as an object and manually attach the verified project ref as `project_ref`. Store snapshots privately outside Git; never save credentials or query text. Repeat after a comparable sales/business interval (for example 24 hours). Do not poll aggressively, reset stats, run EXPLAIN ANALYZE, or scan business data in production for this check.

Compare two samples offline, with no dependencies or network:

```sh
node scripts/post-pro-baseline-delta.mjs before.json after.json
node --test scripts/tests/post-pro-baseline-delta.test.mjs
```

The script rejects different declared project/database identities, missing/reset counters, decreasing counters, invalid samples and nonchronological timestamps. Identity labels must be verified at acquisition; the offline script cannot authenticate the origin of input files. Exit 0 means comparable (not necessarily healthy), 2 means rebaseline required, and 1 means invalid input. Report cumulative counter deltas and rate, not elapsed-total values. The database connection count divided by the server maximum is a partial indicator, not a complete pool/server saturation metric. The SQL and comparator do not observe CPU, RAM, hardware IOPS, burst balance, or application latency.

## Dashboard evidence captured on 2026-12-20 ICT

Both existing instances still use Nano compute, despite the Pro organization subscription. Observations are from the signed-in Supabase infrastructure dashboards; they are not guarantees of future capacity.

| Dashboard signal | CpiPOS-001 | Communications |
|---|---:|---:|
| CPU utilization, snapshot | 9% | 3% |
| Memory utilization, snapshot | 62% | 49% |
| CPU / memory values displayed for Dec 12–19 | 26% / 71% | 10% / 60% |
| Minimum remaining disk IO burst balance, 7 days | 70% | 99% |
| Disk used / allocated | 0.57 / 2 GB | 0.27 / 2 GB |
| Provisioned disk IOPS / throughput | 3000 / 125 MB/s | 3000 / 125 MB/s |
| Database connections, dashboard snapshot | 22/60 | 6/60 |
| Latest completed backup (UTC) | Dec 18 22:03:19 | Dec 18 21:42:06 |

Seven daily physical snapshots were visible for each project. Database backups do not include Storage objects; no restore test was performed. The infrastructure dashboard showed Spend Cap enabled for both, with an 8 GB disk limit. Compute hours themselves are not covered by Spend Cap. Health status is distinct from API and Postgres log events; Primary showed 24 Postgres errors and 24 API gateway warnings in its overview, which should be correlated with application errors and operational periods before any attribution.

### Next controlled compute change

The dashboard displayed Nano and Micro at the same $0.01344 per compute hour; Nano has up to 0.5 GB RAM and Micro has 1 GB RAM. Official Supabase documentation confirms equal pricing for Nano and Micro in paid organizations and downtime during upgrade. Recommendation: first upgrade **only CpiPOS-001** to Micro during an explicitly approved maintenance window after confirming all stores have paused transactions, a current backup is available, the approved scope and final displayed rate are unchanged, and rollback/incident paths are ready. Afterward verify project health, connections, application availability and actual retail/wholesale smoke tests; compare usage over a comparable business interval. Do not upgrade the Communications project concurrently. Defer larger paid compute, IOPS/disk adjustments and region changes while evidence does not justify them. A same hourly rate is not a guarantee of the invoice total, taxes or credits. No infrastructure change was made.

Official references: https://supabase.com/docs/guides/platform/compute-and-disk and https://supabase.com/docs/guides/platform/manage-your-usage/compute .

## Decision gates

1. In each existing Supabase dashboard, capture the Database report and Infrastructure settings for compute size, CPU, memory, actual read/write IOPS and throughput, Disk IO budget (including minimum balance), connection usage/pooler and 24h/7d patterns. Verify Backup status and the latest successfully completed backup. Do not change settings, purchase add-ons or initiate a restore in production. Compare with Vercel POS latency/error trends and store operating hours.
2. Audit RPC grants and authorization at source against live signatures and callers. Prioritize mutation of orders/products/payments/administrative functions and employee/HR data. Verify unauthorized tenant A/tenant B, same tenant different branch, staff/manager/owner, IT admin and service role paths in isolated QA. Do not bulk revoke authenticated access or convert SECURITY DEFINER functions just to suppress an advisor warning.
3. For duplicate permissive RLS, inspect all commands and role scopes before consolidation. On Primary, products/orders/order_items/payments each currently have SELECT plus ALL policies for authenticated, and products also has restrictive browser inventory-write policies. Preserve all these write restrictions, ownership rules, IT-admin access and checks; do not remove ALL policies without equivalent INSERT/UPDATE/DELETE behavior. A candidate may separate command-specific policies on one table after live/source drift review, run authorization equivalence in synthetic Postgres 17 fixtures, then independently review. No automatic DDL accompanies this runbook.
4. Confirm Auth leaked-password protection requirements and customer sign-in/reset behavior for both projects; pursue targeted configuration approval separately. Audit what resides in public schema before moving any extension. Verify restore drills in an authorized isolated environment only.
5. Optimize measured workload first (avoid repeated metadata introspection and unnecessary application polling; use bounded queries). Keep CpiPOS-001 in Mumbai and Communications in Singapore until end-to-end latency evidence justifies a separate migration project. The current main source `apps/backoffice-web/vercel.json` configures region `bom1` (Mumbai) and disables Git-triggered deployment, so the POS backend and Primary are intended to share a region; verify the actual deployed region before drawing latency conclusions. Pro subscription is not proof of a larger compute instance. Compute/region/IOPS/PITR, configuration changes, migrations, merge/deploy and paid infrastructure require separately scoped approval.
6. Follow the existing stable-package change-control and source migration provenance gates; CI, independent review, multi-tenant and multi-branch QA, rollback and controlled release before any production write. Do not touch the retired CpiPOS-002, create a preview deployment, or change Android/Windows/printing behavior for this source-only diagnostic.

References: PostgreSQL 17 monitoring statistics, Supabase Compute and Disk, Supabase observability reports, Supabase regions, Supabase cost control and database backups. The existing operational runbook remains authoritative for incident escalation.

## Controlled compute change — 2026-12-20 ICT

User explicitly approved changing only Primary Nano to Micro, confirmed all stores had paused sales, and authorized the automatic restart. Preflight: Pro subscription, both projects ACTIVE_HEALTHY, completed health checks with zero warning/critical findings, and 21 idle client connections with no other client states in the lightweight activity snapshot. The latest verified daily backups are listed above. The Supabase review dialog quoted before and after compute $9.68/month each, +$0.00/month excluding applicable taxes, with automatic restart and no other listed change. Confirmed once; dashboard reported resizing and the project API reported RESIZING. No database SQL writes, data/configuration changes beyond the approved compute size change, merge, or deploy were performed.

Post-change: at 02:32:02 ICT (2026-12-19 19:32:02 UTC), read-only SQL succeeded; server start 02:31:49 ICT, 7 database connections at sampling, server maximum 60. Both projects ACTIVE_HEALTHY with completed health checks and zero warning/critical findings. Infrastructure dashboard explicitly showed Micro selected, 1 GB RAM, $0.01344/hour, Nano disabled. Communications was left unchanged. Dashboard still displayed historical/near-real-time usage during transition; do not infer performance gains until comparable representative workload data has been captured. Customer POS sales/payment/printing and end-to-end application workflow tests are still pending; start with controlled operator smoke tests, resume normal activity only if those pass, monitor errors/latency and compare a fresh baseline over a representative 24-hour business window. The pre-restart stats continuity must be checked by the offline comparator; do not assume counters survived the restart. The $9.68 figure is per-project compute estimate, not the organization invoice.
