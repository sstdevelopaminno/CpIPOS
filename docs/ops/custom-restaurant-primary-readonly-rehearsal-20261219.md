# Protected Primary schema-only rehearsal — CUSTOM Restaurant PR #779

Owner approved preparation of this workflow on 2026-12-19 ICT. It is separate
from the restaurant release PR because the existing production read-only
Environment allows only main with required approver, no administrator bypass.
Do not modify that environment, its credentials, other deployment workflows,
or prior production checkpoint. This PR is infrastructure-only, no Vercel
deployment or database migration. No new Supabase project or customer data.

Reason: PR #779 exact reviewed migration package SHA-256
831c358d8749b506e9529c8afa75d66e89473048f80626542455b1fdd989f754 passed
offline generation, local synthetic atomic install and rollback. Read-only
inventory showed Primary 401 version IDs, Git 293, missing 224, extra 116.
Full historical replay is blocked; never CLI repair/reset or push all
migrations to Primary. Schema-only rehearsal is additional evidence, not a
repair of that history discrepancy.

The PR job checks disconnected disposable PostgreSQL image and schema restore
using only synthetic objects. The protected job is manual dispatch from main
only, uses existing pos-schema-readonly approver and enable flag; no branch
secret access. Production role must have TLS verify-full, project-bound host,
read-only session, no admin/replication/bypassrls. Uses bounded schema-only
pg_dump (no data, no publications/subscriptions, refuses foreign servers and
subscriptions), no credentials as command arguments, no dump/role/error/log
artifact, no export to external storage. The dump is private temporary runner
storage and destroyed at exit. Role names only, no passwords, no copied
administrative privilege; role membership/owner equivalence is not certified.
Restores into a disconnected local PostgreSQL container matching the live
Supabase version 17.6.1.121, then executes the immutable hash-verified candidate
SQL exclusively inside it. Any incompatible image, insufficient read-only
role, timeout, extension, schema or grant mismatch fails closed. Never weaken
verification to get a pass. No prod DB DDL/release flags, merge of PR #779,
print command or activation. Do not run PR-provided code with protected secrets.

After CI and independent review of this infrastructure PR, obtain the required
merge authorization and dispatch on main. The Environment approver must approve
the actual read-only job independently; no admin bypass. Success is schema-only
install/rollback evidence, not complete production-shaped data or role
regression or physical UAT. Failures must be resolved without altering the
production database or history. PR #779 still requires applicable Change
Control, final exact-head CI/build, independent review, physical regression,
actual controlled branch-only release and POS-118 UAT.

## POS-118 direct food candidate (2026-12-22)
This separate infrastructure-only PR prepares the existing protected main-only workflow to select `pos118-direct-v2`, pinned to application PR #815 exact SHA `c44eaf52388935fc0fe9a29b5d132cd653536925`. The pinned 13 SQL fragments are independently hashed, then assembled using an explicit allowlisted order, stripping only their original outer begin/commit boundaries and verifying the whole atomic bundle hash `7eb923a9311c21bd6c46fc1ddab987dbc9089dc6c5212658021f15aecb179d4a`. No arbitrary branch, SHA, SQL, secret, project, or URI input is accepted. Smoke tests use synthetic bytes only; the protected flow continues to require the existing independent pos-schema-readonly environment approver and restricted TLS connection, isolated no-network PostgreSQL container, schema-only capture, empty/RLS/ACL assertions and atomic rollback comparison. Prior profiles remain unchanged. No candidate SQL runs on Primary; no source profile is a release approval. Do not merge or dispatch until application exact-head Final CI, independent Code/Security Review and infrastructure exact-head CI/security review pass. Any application SHA change requires a fresh pin/review. No Vercel deploy, new project, repair, flags, production migration, physical test, or permission change.
