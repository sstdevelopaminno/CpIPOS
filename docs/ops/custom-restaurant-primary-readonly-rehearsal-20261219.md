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
