# POS-118 metadata-only prototype — 2026-12-20
Owner approved development, synthetic QA and a separate PR only. No production grants, credentials, schema writes, APK distribution, application deployments or changes to protected environment are authorized.

## Problem
Protected Run #11 (50600998659) validated the unchanged migration checksum, then failed before connection with URI_AUTHORITY_PARSE. No dedicated non-BYPASSRLS schema reader has been identified. Giving a full-schema pg_dump role blanket SELECT (or MAINTAIN) is not an acceptable workaround: it increases authority and some non-public schemas have tables without RLS.

## Experimental boundary
This PR adds a separate PR-only, secret-free CI job. A fresh disconnected PostgreSQL 17 database uses synthetic objects and a non-member NOINHERIT role with no effective application relation/column/sequence privileges and no reachable application SECURITY DEFINER routines. The collector requires that exact fixture database, login identity and read-only repeatable-read transaction; it reads explicit system-catalog fields, never application rows, logs only fixed test result codes, exports no artifacts, and deletes temporary files and containers. Any privilege uncertainty fails closed. This is not a live reader or a role provisioning script.

Projection v1 hashes/comparisons cover selected public/app relations, columns/defaults, constraints, indexes, RLS flags and policies, noninternal triggers, routine definitions/ACL/owner/config, enum/domain definitions and sequence definitions. Test fixture checks stable metadata when rows change, access denial, reversible shape/ACL changes and rejection of excessive permissions. Snapshot bytes are kept locally, not published. Definitions can themselves contain secrets; do not upload or log them.

## Not equivalent to full protected rehearsal
This is a feasibility proof, not production-shaped schema capture/restore. It does not yet cover every schema/object type, extension/member dependencies, role memberships, all default privileges, ownership/partition/inheritance topology, publication/subscription/foreign metadata, dependency ordering or whole-schema reconstruction. Do not infer that identical projection hashes prove complete schema equality. PR #795 remains dormant and blocked. The existing main-only workflow, exact candidate, checksum, protected environment and reviewer are unchanged; no new workflow can connect to production. Never add production credentials here.

Next before any live use: independent code/security review, complete coverage/dependency and restore parity against an independently captured schema-only disposable benchmark; prove no row access and no executable privileged path for any proposed account; separately approve reviewed connection/credential/role changes and main-only protected integration if feasible. Preserve actual capture/restore, atomic candidate rollback and dormant installation gates, exact history/drift checks, safe stopped-sales window and physical UAT. No broad read grants, account reuse, migration repair or bypass of approval. If parity cannot be proved, hold release and use an independently approved secure schema-only capture method instead.

Rollback: revert this isolated prototype PR if merged later; no runtime, migration or data changes to reverse. No Vercel deploy for docs/CI-only work.
