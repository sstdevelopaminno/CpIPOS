#!/usr/bin/env bash
# Main-only protected, read-only schema capture and disconnected rehearsal.
# No dump artifacts, data exports, production DDL, credentials in logs or migration apply on Primary.
set -euo pipefail
umask 077
mode="${1:-}"
test "$mode" = smoke || test "$mode" = protected
# The helper accepts synthetic URLs in the disconnected smoke job, or reads
# the existing Environment secret only in protected mode. Never log a URL or
# include it in a command-line argument. Any unexpected syntax fails closed.
schema_connection_url() {
  python3 - "${1:-protected}" <<'PY'
import os, sys, urllib.parse

REF = "deejlitaivfnsbwqdugy"
DIRECT = "db." + REF + ".supabase.co"

class RejectedURI(ValueError):
    """Carry only fixed reason codes, never parser messages or input values."""
    def __init__(self, *codes):
        self.codes = codes
        super().__init__("URI validation rejected")

def normalize(raw):
    if not raw:
        raise RejectedURI("URI_EMPTY")
    if any(ord(ch) <= 32 or ord(ch) == 127 for ch in raw):
        raise RejectedURI("URI_CONTROL_OR_SPACE")
    scheme, sep, rest = raw.partition("://")
    authority, slash, tail = rest.partition("/")
    creds, at, hostport = authority.rpartition("@")
    if (sep and slash and at and creds and "@" not in creds
            and hostport in ("[" + DIRECT + "]", "[" + DIRECT + "]:5432")):
        # Unchanged literal project-bound DNS normalization.
        raw = scheme + sep + creds + at + hostport.replace("[", "").replace("]", "") + slash + tail
    try:
        u = urllib.parse.urlsplit(raw)
        host, user = u.hostname or "", urllib.parse.unquote(u.username or "")
    except (ValueError, UnicodeError):
        raise RejectedURI("URI_AUTHORITY_PARSE") from None
    failures = []
    direct = host == DIRECT
    pooled = host.endswith(".pooler.supabase.com") and user.endswith("." + REF)
    if u.scheme not in ("postgres", "postgresql"):
        failures.append("URI_SCHEME")
    if not (direct or pooled):
        failures.append("URI_HOST_OR_POOLER_PROJECT")
    if u.netloc.count("@") != 1 or not user or not u.password:
        failures.append("URI_USERINFO")
    if u.fragment:
        failures.append("URI_FRAGMENT")
    if u.path != "/postgres":
        failures.append("URI_DATABASE_PATH")
    try:
        q = urllib.parse.parse_qs(u.query, keep_blank_values=True, strict_parsing=True)
    except (ValueError, UnicodeError):
        failures.append("URI_QUERY_FORMAT")
    else:
        if set(q) - {"sslmode", "sslrootcert"}:
            failures.append("URI_QUERY_OPTION")
        if q.get("sslmode") != ["verify-full"]:
            failures.append("URI_TLS_MODE")
        if "sslrootcert" in q and q["sslrootcert"] != ["system"]:
            failures.append("URI_TLS_ROOTCERT")
    try:
        if u.port not in (None, 5432):
            failures.append("URI_PORT")
    except ValueError:
        failures.append("URI_PORT")
    if failures:
        raise RejectedURI(*failures)
    return raw

if sys.argv[1] == "smoke":
    prefix = "postgresql://synthetic_readonly:p%40ss%5B%5D@"
    suffix = "/postgres?sslmode=verify-full&sslrootcert=system"
    direct_url = prefix + DIRECT + ":5432" + suffix
    assert normalize(direct_url) == direct_url
    assert normalize(prefix + "[" + DIRECT + "]:5432" + suffix) == direct_url
    assert normalize(prefix + "[" + DIRECT + "]" + suffix) == prefix + DIRECT + suffix
    pool_url = "postgres://synthetic_readonly." + REF + ":synthetic@aws-0-test.pooler.supabase.com:5432" + suffix
    assert normalize(pool_url) == pool_url
    rejected = [
        prefix + "[not-approved.example]" + suffix,
        prefix + "[" + DIRECT + "]:6543" + suffix,
        prefix + "[" + DIRECT + "].evil.example" + suffix,
        prefix + DIRECT + ".evil.example" + suffix,
        prefix + "[" + DIRECT + suffix,
        prefix + DIRECT + "," + DIRECT + suffix,
        prefix + DIRECT + suffix.replace("verify-full", "require"),
        prefix + DIRECT + suffix + "&sslmode=disable",
        prefix + DIRECT + suffix + "&options=-c",
        prefix + DIRECT + suffix + "#x",
        prefix + DIRECT + suffix.replace("system", "wrong"),
        prefix + DIRECT + suffix.replace("/postgres", "/other"),
        "postgresql://synthetic_readonly@" + DIRECT + suffix,
        "postgresql://synthetic_readonly:raw@pass@" + DIRECT + suffix,
        pool_url.replace(REF, "wrong_project"),
        pool_url.replace("aws-0-test.pooler.supabase.com", "[aws-0-test.pooler.supabase.com]"),
        prefix + DIRECT + suffix + "\n",
        prefix + DIRECT + suffix.replace("verify-full", "verify-ca"),
    ]
    for bad in rejected:
        try:
            normalize(bad)
        except (ValueError, UnicodeError):
            continue
        raise AssertionError("An unapproved synthetic URL was accepted")
    print("SCHEMA_READONLY_URI_NORMALIZATION_SYNTHETIC_22_PASS")
    # Check that only the fixed reason code(s) describe each rejection;
    # no username, password, hostname, query value or parser exception is emitted.
    expected = [
        "URI_AUTHORITY_PARSE", "URI_AUTHORITY_PARSE", "URI_AUTHORITY_PARSE",
        "URI_HOST_OR_POOLER_PROJECT", "URI_AUTHORITY_PARSE", "URI_HOST_OR_POOLER_PROJECT",
        "URI_TLS_MODE", "URI_TLS_MODE", "URI_QUERY_OPTION", "URI_FRAGMENT",
        "URI_TLS_ROOTCERT", "URI_DATABASE_PATH", "URI_USERINFO", "URI_USERINFO",
        "URI_HOST_OR_POOLER_PROJECT", "URI_AUTHORITY_PARSE", "URI_CONTROL_OR_SPACE",
        "URI_TLS_MODE"
    ]
    for bad, code in zip(rejected, expected, strict=True):
        try:
            normalize(bad)
        except RejectedURI as error:
            assert code in error.codes
        else:
            raise AssertionError("Synthetic URL unexpectedly accepted")
    try:
        normalize(prefix + DIRECT + ":6543/other?sslmode=require&options=-c")
    except RejectedURI as error:
        assert set(error.codes) == {"URI_DATABASE_PATH", "URI_QUERY_OPTION", "URI_TLS_MODE", "URI_PORT"}
        assert str(error) == "URI validation rejected"
    else:
        raise AssertionError("Multiple invalid URI fields unexpectedly accepted")
    print("SCHEMA_READONLY_URI_REASON_CODES_19_PASS")
elif sys.argv[1] == "protected":
    try:
        sys.stdout.write(normalize(os.environ["CPI_SCHEMA_DATABASE_URL"]))
    except RejectedURI as error:
        # Only fixed source-defined diagnostic categories, not any raw value.
        raise SystemExit("SCHEMA_READONLY_URI_REJECTED: " + ",".join(error.codes)) from None
    except (KeyError, ValueError, UnicodeError):
        raise SystemExit("SCHEMA_READONLY_URI_REJECTED: URI_VALIDATION_ERROR") from None
else:
    raise SystemExit("Invalid connection validation mode")
PY
}
if [ "$mode" = smoke ]; then schema_connection_url smoke; fi
image='supabase/postgres:17.6.1.121@sha256:69e57a409628a809e3778a4d176eb97e32d7c961131ac025b77ad094c0b2d49e'
work="$(mktemp -d)"
container="cpi-mobile-schema-${GITHUB_RUN_ID:?}-${GITHUB_RUN_ATTEMPT:?}"
trap 'docker rm -f "$container" >/dev/null 2>&1 || true; rm -rf "$work"' EXIT
# The local database has no route to production or the internet.
docker run --rm -d --network none --name "$container" -e POSTGRES_PASSWORD=synthetic-test-only "$image" > /dev/null
# initdb launches a temporary socket-only postmaster, then shuts it down.
# Wait for the final TCP listener on the isolated container's own loopback.
ready=0
for i in {1..120}; do
  if docker exec "$container" pg_isready -h 127.0.0.1 -U postgres >/dev/null 2>&1; then
    ready=$((ready+1))
    if [ "$ready" -ge 3 ]; then break; fi
  else
    ready=0
  fi
  sleep 1
done
test "$ready" -ge 3 || { echo 'DISCONNECTED_POSTGRES_NOT_READY'; exit 1; }
local_sql() {
  docker exec -i "$container" psql -X -v ON_ERROR_STOP=1 -U postgres -d cpi_mobile_rehearsal "$@"
}
docker exec "$container" createdb -U postgres -T template0 cpi_mobile_rehearsal > "$work/local-create.log" 2>&1 || { echo 'LOCAL_CREATE_FAILED'; exit 1; }
if [ "$mode" = smoke ]; then
  printf 'create table public.smoke_marker(id integer primary key);\n' | local_sql >/dev/null
  docker exec "$container" pg_dump -U postgres --schema-only --format=custom cpi_mobile_rehearsal > "$work/smoke.dump"
  docker exec "$container" createdb -U postgres -T template0 cpi_mobile_smoke_restore >/dev/null
  docker exec -i "$container" pg_restore -U postgres --exit-on-error -d cpi_mobile_smoke_restore < "$work/smoke.dump" > "$work/smoke-restore.log" 2>&1
  test "$(docker exec "$container" psql -XAt -U postgres -d cpi_mobile_smoke_restore -c "select count(*) from public.smoke_marker")" = "0"
  echo 'MOBILE_DISCONNECTED_SCHEMA_RESTORE_SMOKE_PASS'
  exit 0
fi
test "$GITHUB_REPOSITORY" = sstdevelopaminno/CpIPOS
test "$GITHUB_REF" = refs/heads/main
test "$GITHUB_EVENT_NAME" = workflow_dispatch
test "${CPI_SCHEMA_PREFLIGHT_ENABLED:-}" = true
test -n "${CPI_SCHEMA_DATABASE_URL:-}"
# Validate and normalize only the exact known bracketed DNS form, before libpq
# sees it. No other host, TLS option, role, credential, or query is rewritten.
# Shell stdout is captured, never logged; do not enable xtrace for this step.
set +x
unset PGHOST PGHOSTADDR PGPORT PGUSER PGPASSWORD PGSERVICE PGSERVICEFILE PGOPTIONS DATABASE_URL SUPABASE_ACCESS_TOKEN SUPABASE_DB_PASSWORD SUPABASE_PROJECT_ID
PGDATABASE="$(schema_connection_url)"
export PGDATABASE
unset CPI_SCHEMA_DATABASE_URL
export PGOPTIONS="-c default_transaction_read_only=on -c statement_timeout=15000 -c lock_timeout=2000"
export PGCONNECT_TIMEOUT=10
# Explicit 17.x client; fail closed if unavailable. No installation with secrets.
client=/usr/lib/postgresql/17/bin
test -x "$client/psql" && test -x "$client/pg_dump" || { echo 'PG17_CLIENT_REQUIRED'; exit 1; }
result="$("$client/psql" -XAt -v ON_ERROR_STOP=1 -c "SELECT current_setting('transaction_read_only') || ':' || current_setting('server_version_num') || ':' || CASE WHEN r.rolsuper OR r.rolcreaterole OR r.rolcreatedb OR r.rolreplication OR r.rolbypassrls THEN 'privileged' ELSE 'restricted' END FROM pg_roles r WHERE r.rolname=current_user" 2>"$work/preflight.err")"
case "$result" in on:17????:restricted) echo 'CPI_POS_SCHEMA_READONLY_AUTH_PASS';; *) echo 'READONLY_AUTH_FAILED'; exit 1;; esac
# Refuse foreign mappings/subscriptions (schema DDL may contain credentials).
test "$("$client/psql" -XAt -v ON_ERROR_STOP=1 -c "select case when not exists(select 1 from pg_foreign_server) and not exists(select 1 from pg_subscription) then 1 else 0 end" 2>"$work/foreign.err")" = 1 || { echo 'EXTERNAL_CONNECTION_METADATA_PRESENT_OR_UNVERIFIABLE'; exit 1; }
# Role names only; no passwords, no credentials, no LOGIN or admin roles copied.
# Names are SQL-quoted by PostgreSQL; only explicitly recreate absent roles locally.
"$client/psql" -XAt -v ON_ERROR_STOP=1 -c "select coalesce(json_agg(rolname order by rolname),'[]'::json) from pg_roles where left(rolname,3)<>'pg_' and rolname<>'postgres'" > "$work/role-names.json" 2>"$work/roles.err"
python3 - "$work" <<'PY'
import json, pathlib, re, sys
work=pathlib.Path(sys.argv[1])
roles=json.loads((work/'role-names.json').read_text())
# No dynamic SQL from arbitrary names. Fail closed on nonstandard roles.
assert all(re.fullmatch(r'[a-zA-Z_][a-zA-Z0-9_]{0,62}', role) for role in roles)
with (work/'roles.sql').open('w') as target:
    for role in roles:
        target.write(f'''DO $role$ BEGIN IF NOT EXISTS (SELECT 1 FROM pg_roles WHERE rolname='{role}') THEN CREATE ROLE "{role}" NOLOGIN; END IF; END $role$;\n''')
PY
# Schema-only capture, never rows or secrets from table contents. Bounded
# locks and wall clock. No uploads or output of schema contents/errors to logs.
timeout 90 "$client/pg_dump" --schema-only --format=custom --no-subscriptions --no-publications --lock-wait-timeout=2s --file="$work/schema.dump" > "$work/dump.stdout" 2>"$work/dump.err" || { echo 'READONLY_SCHEMA_CAPTURE_FAILED'; exit 1; }
unset PGDATABASE PGOPTIONS PGCONNECT_TIMEOUT
echo 'CPI_PRIMARY_SCHEMA_ONLY_CAPTURE_PASS'
# All subsequent commands are against the disconnected disposable container.
# Do not transfer the production URL or any GitHub token into the container.
local_sql < "$work/roles.sql" > "$work/role-restore.log" 2>&1 || { echo 'LOCAL_ROLE_RESTORE_FAILED'; exit 1; }
docker exec -i "$container" pg_restore -U postgres --exit-on-error --no-owner -d cpi_mobile_rehearsal < "$work/schema.dump" > "$work/schema-restore.log" 2>&1 || { echo 'ISOLATED_SCHEMA_RESTORE_FAILED'; exit 1; }
echo 'CPI_PRIMARY_SCHEMA_ONLY_RESTORE_PASS'
# Candidate bundle assembled by the immutable source fetch step, never by PR scripts.
candidate="${RUNNER_TEMP:?}/cpi-mobile-a1-a7/candidate.sql"
rollback="${RUNNER_TEMP:?}/cpi-mobile-a1-a7/rollback.sql"
test -s "$candidate" && test -s "$rollback"
snapshot() {
  docker exec "$container" pg_dump -U postgres --schema-only --no-owner --no-comments cpi_mobile_rehearsal | sed '/^\\restrict /d; /^\\unrestrict /d'
}
snapshot > "$work/before.sql" 2>"$work/before.err"
local_sql < "$rollback" > "$work/migration-rollback.log" 2>&1 || { echo 'RW_FULL_SCHEMA_ATOMIC_ROLLBACK_FAILED'; exit 1; }
snapshot > "$work/after.sql" 2>"$work/after.err"
cmp -s "$work/before.sql" "$work/after.sql" || { echo 'RW_FULL_SCHEMA_ROLLBACK_DRIFT'; exit 1; }
echo 'RW_FULL_SCHEMA_ATOMIC_ROLLBACK_PASS'
local_sql < "$candidate" > "$work/migration-install.log" 2>&1 || { echo 'RW_FULL_SCHEMA_DORMANT_INSTALL_FAILED'; exit 1; }
local_sql > "$work/verify.log" 2>&1 <<'SQL'
do $check$ declare n text; begin
 foreach n in array array['public.rw_checkout_release','public.rw_checkout_quotes','public.rw_cash_intents_v1','public.rw_cash_cancel_audit_v1','app.rw_mobile_shared_release_v1','app.rw_mobile_close_receipts_v1'] loop
  if to_regclass(n) is null then raise exception 'INCOMPLETE_INSTALL';end if;
  if not exists(select 1 from pg_class where oid=to_regclass(n) and relrowsecurity) then raise exception 'RLS_MISSING';end if;
  if not exists(select 1 from pg_constraint where conrelid=to_regclass(n) and convalidated and pg_get_expr(conbin,conrelid)='false') and n not in ('public.rw_checkout_quotes') then raise exception 'HARD_FENCE_MISSING';end if;
 end loop;
 if exists(select 1 from public.rw_checkout_release) or exists(select 1 from public.rw_checkout_quotes) or exists(select 1 from public.rw_cash_intents_v1) or exists(select 1 from app.rw_mobile_shared_release_v1) or exists(select 1 from app.rw_mobile_close_receipts_v1) then raise exception 'UNEXPECTED_ACTIVATION';end if;
 if exists(select 1 from pg_trigger where not tgisinternal and tgname in ('rw_exclusive_order_insert_v1','rw_exclusive_payment_insert_v1','rw_exclusive_item_insert_v1','rw_registered_quote_insert_v1','rw_exclusive_order_mutation_v1','rw_exclusive_payment_mutation_v1','rw_exclusive_item_mutation_v1')) then raise exception 'UNEXPECTED_SHARED_TRIGGER';end if;
 if exists(select 1 from pg_roles r cross join (values ('public.rw_checkout_cash_v1(uuid,uuid,uuid,uuid,uuid,jsonb,bigint,bigint,text,uuid,text)'),('app.rw_mobile_expired_trial_payment_evidence_v1(uuid,uuid,uuid,uuid,uuid)')) f(signature) where r.rolname in ('anon','authenticated','service_role') and has_function_privilege(r.oid,f.signature,'EXECUTE')) then raise exception 'UNEXPECTED_EXECUTE';end if;
end $check$;
SQL
echo 'RW_FULL_SCHEMA_DORMANT_INSTALL_PASS'
echo 'Schema-only exact A1-A7 rehearsal; no live data, role-membership equivalence, load or physical UAT.'
