# POS-118 local full-schema rehearsal (review-only)
 
This is a release gate, **not a deployment or a Production migration command**. It pins PR #862 `be524c897327123d8d4e6de4d7baee0e8608ed9b` (writer fences/unscheduled worker), PR #867 `7ff1f3a349d7e7b06f75dcacaaf66489daf9150d` (expenses/receipt) and #867 pre-activation rollback. Do not schedule the midnight worker. Do not grant privileges, change Production, send passwords/exports to chat, commit the private bundle or run an unknown print job again.

## Prerequisites and one local run
On the owner's trusted administrator Windows computer: existing authorized Primary credentials, the previously approved PostgreSQL 17 client at `%USERPROFILE%\Downloads\CPI-PG17\pgsql\bin`, Python 3, Git, and local Docker Desktop (Linux containers, no remote context). The script reuses the exact previously reviewed Windows read-only exporter, its TLS checks, masked password dialog, strict local ACL and schema-only capture. No temporary DB role or upload is requested. For a previously captured fresh schema-only bundle, use the alternate command below rather than recapture.

In a clean checkout of the repository (do not discard unrelated work), fetch the dedicated **ops/pos118-shift-schema-rehearsal-20261225** branch and the #862 branch/commit, and open the ops branch in a separate worktree. Both pinned candidate commits must be locally present. From the ops worktree root:
 
```powershell
docker pull supabase/postgres:17.6.1.121@sha256:69e57a409628a809e3778a4d176eb97e32d7c961131ac025b77ad094c0b2d49e
python scripts/ops/rehearse-pos118-shift-schema.py --selftest --pins
python scripts/ops/rehearse-pos118-shift-schema.py --capture-local
```

The existing database password is entered only in the local masked dialog. Capture is read-only and schema-only. No private archive is uploaded or stored in the repository. No row data, external connection mappings, credential-bearing subscription entries or published data are restored. The pinned Docker container has no network, host mounts or port exposure, uses its own local disposable database and is removed at the end.

Alternative for an already-authorized trusted local private schema-only bundle that is less than two hours old (use the SHA256 recorded by the trusted exporter):
 
```powershell
python scripts/ops/rehearse-pos118-shift-schema.py --bundle "C:\private\bundle.json" --sha256 EXPORTER_RECORDED_SHA256
```

## Expected evidence
The runner restores the real schema only, verifies an atomic rollback of both exact SQL candidates, applies #862 dormant writer fences and #867, verifies selected ACLs and trigger presence, executes the empty #867 rollback, compares schema to the post-#862 snapshot, reinstalls #867, checks ACLs/trigger presence and removes the temporary container. A success must end in `POS118_FULL_SCHEMA_REHEARSAL_PASS` with exit code 0. Report only fixed PASS/error status lines to the release reviewer, never private DB definitions, passwords or archives. If an error occurs, stop and investigate privately; don't loosen TLS, isolation or privileges.
 
Static pin and transaction-boundary validation is **not** a successful full-schema restore. Schema-only restore ignores owner and role-attribute/membership parity; it does not prove live-row behavior, workload/latency or printer behavior. Exact-head CI (#867 5/5, combined 33/33), independent reviewed integration/release order, final zero-session/no-payment/no-open-shift preflight, and applicable new-feature UAT remain independent gates. **No Production deployment has been performed by this runner.**
