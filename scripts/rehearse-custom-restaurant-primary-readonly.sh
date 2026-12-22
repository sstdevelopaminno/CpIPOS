#!/usr/bin/env bash
# Main-only protected, read-only schema capture and disconnected rehearsal.
# No dump artifacts, data exports, production DDL, credentials in logs or migration apply on Primary.
set -euo pipefail
umask 077
mode="${1:-}"
test "$mode" = smoke || test "$mode" = protected || test "$mode" = private_export
candidate_profile="${2:-restaurant}"
case "$candidate_profile" in
  restaurant) candidate_sha256='831c358d8749b506e9529c8afa75d66e89473048f80626542455b1fdd989f754' ;;
  pos118) candidate_sha256='b89630dcd37ecb083cdecbe2724e44f7548b7203ef933507269e38dfe001332f' ;;
  pos118-direct-v2) candidate_sha256='7eb923a9311c21bd6c46fc1ddab987dbc9089dc6c5212658021f15aecb179d4a' ;;
  *) echo 'UNKNOWN_REVIEWED_CANDIDATE'; exit 1 ;;
esac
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
if [ "$mode" = private_export ]; then
  case "$candidate_profile" in pos118|pos118-direct-v2) ;; *) echo PRIVATE_EXPORT_PROFILE_REJECTED; exit 1 ;; esac
fi
image='supabase/postgres:17.6.1.121@sha256:69e57a409628a809e3778a4d176eb97e32d7c961131ac025b77ad094c0b2d49e'
work="$(mktemp -d)"
container="cpi-restaurant-schema-${GITHUB_RUN_ID:?}-${GITHUB_RUN_ATTEMPT:?}"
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
  docker exec -i "$container" psql -X -v ON_ERROR_STOP=1 -U postgres -d cpi_restaurant_rehearsal "$@"
}
docker exec "$container" createdb -U postgres -T template0 cpi_restaurant_rehearsal > "$work/local-create.log" 2>&1 || { echo 'LOCAL_CREATE_FAILED'; exit 1; }
if [ "$mode" = smoke ]; then
  printf 'create table public.smoke_marker(id integer primary key);\n' | local_sql >/dev/null
  docker exec "$container" pg_dump -U postgres --schema-only --format=custom cpi_restaurant_rehearsal > "$work/smoke.dump"
  docker exec "$container" createdb -U postgres -T template0 cpi_restaurant_smoke_restore >/dev/null
  docker exec -i "$container" pg_restore -U postgres --exit-on-error -d cpi_restaurant_smoke_restore < "$work/smoke.dump" > "$work/smoke-restore.log" 2>&1
  test "$(docker exec "$container" psql -XAt -U postgres -d cpi_restaurant_smoke_restore -c "select count(*) from public.smoke_marker")" = "0"
  # Exercise the closed-export pack/unpack path with a real disconnected
  # schema-only archive. No secrets, no Production connection.
  python3 scripts/qa/pos118-private-schema-bundle.py selftest
  printf '[]\n' > "$work/smoke-roles.json"
  docker exec -i "$container" pg_restore --list < "$work/smoke.dump" > "$work/smoke.toc" 2>"$work/smoke.toc.err"
  python3 scripts/qa/pos118-private-schema-bundle.py pack "$work/smoke.dump" "$work/smoke-roles.json" "$work/smoke.toc" 170006 "$work/smoke-bundle.json" >"$work/smoke-pack.log"
  python3 - "$work" <<'PYTEST'
import hashlib, os, pathlib, subprocess, sys
w=pathlib.Path(sys.argv[1])
raw=(w/'smoke-bundle.json').read_bytes()
out=w/'unpacked'
out.mkdir()
env=os.environ.copy()
for i in range(32):
    env[f'CPI_POS118_SCHEMA_EXPORT_{i+1:02d}']=raw[i*40000:(i+1)*40000].decode('ascii')
subprocess.run(['python3','scripts/qa/pos118-private-schema-bundle.py','unpack',str(out),hashlib.sha256(raw).hexdigest()],env=env,check=True)
assert (out/'schema.dump').read_bytes()==(w/'smoke.dump').read_bytes()
PYTEST
  # Real PG17 archive descriptor regression: a server with no user mapping.
  # The validator must reject it even if a pre-capture catalog check missed it.
  printf 'CREATE FOREIGN DATA WRAPPER cpi_synthetic_fdw; CREATE SERVER cpi_synthetic_server FOREIGN DATA WRAPPER cpi_synthetic_fdw;\n' | local_sql > "$work/foreign-fixture.log" 2>&1
  docker exec "$container" pg_dump -U postgres --schema-only --format=custom cpi_restaurant_rehearsal > "$work/foreign-fixture.dump"
  docker exec -i "$container" pg_restore --list < "$work/foreign-fixture.dump" > "$work/foreign-fixture.toc" 2>"$work/foreign-fixture.err"
  grep -Eq '^[0-9]+;[[:space:]]+[0-9]+[[:space:]]+[0-9]+[[:space:]]+SERVER[[:space:]]' "$work/foreign-fixture.toc" || { echo 'PRIVATE_EXPORT_SERVER_DESCRIPTOR_NOT_TESTED'; exit 1; }
  if python3 scripts/qa/pos118-private-schema-bundle.py toc "$work/foreign-fixture.toc" > "$work/foreign-fixture-check.log" 2>&1; then
    echo 'PRIVATE_EXPORT_SERVER_UNEXPECTEDLY_ALLOWED'; exit 1
  fi
  grep -qx 'PRIVATE_EXPORT_VALIDATION_FAILED' "$work/foreign-fixture-check.log"
  echo 'PRIVATE_EXPORT_REAL_PG17_SERVER_REJECTION_PASS'
  echo 'RESTAURANT_DISCONNECTED_SCHEMA_RESTORE_SMOKE_PASS'
  exit 0
fi
test "$GITHUB_REPOSITORY" = sstdevelopaminno/CpIPOS
test "$GITHUB_REF" = refs/heads/main
test "$GITHUB_EVENT_NAME" = workflow_dispatch
test "${CPI_SCHEMA_PREFLIGHT_ENABLED:-}" = true
if [ "$mode" = protected ]; then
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
# Schema-only capture, never rows or secrets from table contents. Bounded
# locks and wall clock. No uploads or output of schema contents/errors to logs.
timeout 90 "$client/pg_dump" --schema-only --format=custom --no-subscriptions --no-publications --lock-wait-timeout=2s --file="$work/schema.dump" > "$work/dump.stdout" 2>"$work/dump.err" || { echo 'READONLY_SCHEMA_CAPTURE_FAILED'; exit 1; }
unset PGDATABASE PGOPTIONS PGCONNECT_TIMEOUT
echo 'CPI_PRIMARY_SCHEMA_ONLY_CAPTURE_PASS'
else
  # Explicit independent owner-export handoff. No DATABASE_URL, secret
  # credentials or connection path may be supplied to the disconnected restore.
  test "${CPI_POS118_PRIVATE_EXPORT_ENABLED:-}" = true
  test -z "${CPI_SCHEMA_DATABASE_URL:-}"
  set +x
  unset PGHOST PGHOSTADDR PGPORT PGUSER PGPASSWORD PGDATABASE PGSERVICE PGSERVICEFILE PGOPTIONS DATABASE_URL SUPABASE_ACCESS_TOKEN SUPABASE_DB_PASSWORD SUPABASE_PROJECT_ID
  python3 scripts/qa/pos118-private-schema-bundle.py unpack "$work" "${CPI_POS118_EXPORT_SHA256:?}"
  for i in {01..32}; do unset "CPI_POS118_SCHEMA_EXPORT_$i"; done
  docker exec -i "$container" pg_restore --list < "$work/schema.dump" >"$work/export.toc" 2>"$work/export.toc.err" || { echo 'PRIVATE_EXPORT_TOC_REJECTED'; exit 1; }
  python3 scripts/qa/pos118-private-schema-bundle.py toc "$work/export.toc"
  echo 'CPI_PRIMARY_PRIVATE_SCHEMA_EXPORT_ACCEPTED'
fi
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
# All subsequent commands are against the disconnected disposable container.
# Do not transfer the production URL or any GitHub token into the container.
local_sql < "$work/roles.sql" > "$work/role-restore.log" 2>&1 || { echo 'LOCAL_ROLE_RESTORE_FAILED'; exit 1; }
docker exec -i "$container" pg_restore -U postgres --exit-on-error --schema-only --no-owner --no-subscriptions --no-publications -d cpi_restaurant_rehearsal < "$work/schema.dump" > "$work/schema-restore.log" 2>&1 || { echo 'ISOLATED_SCHEMA_RESTORE_FAILED'; exit 1; }
echo 'CPI_PRIMARY_SCHEMA_ONLY_RESTORE_PASS'
# Candidate is a fixed reviewed immutable file fetched by the trusted workflow
# before the protected step; no feature-branch scripts are executed.
candidate="${RUNNER_TEMP:?}/cpi-restaurant-candidate.sql"
printf '%s  %s\n' "$candidate_sha256" "$candidate" | sha256sum -c -
python3 - "$candidate" "$work/rollback.sql" <<'PY'
from pathlib import Path
import sys
p=Path(sys.argv[1]).read_bytes()
assert p.endswith(b"\ncommit;\n")
Path(sys.argv[2]).write_bytes(p[:-len(b"commit;\n")]+b"rollback;\n")
PY
snapshot() {
  docker exec "$container" pg_dump -U postgres --schema-only --no-owner --no-comments cpi_restaurant_rehearsal | sed '/^\\restrict /d; /^\\unrestrict /d'
}
snapshot > "$work/before.sql" 2>"$work/before.err"
local_sql < "$work/rollback.sql" > "$work/migration-rollback.log" 2>&1 || { echo 'PRODUCTION_SHAPED_ATOMIC_ROLLBACK_FAILED'; exit 1; }
snapshot > "$work/after.sql" 2>"$work/after.err"
cmp -s "$work/before.sql" "$work/after.sql" || { echo 'PRODUCTION_SHAPED_SCHEMA_ROLLBACK_DRIFT'; exit 1; }
echo 'PRODUCTION_SHAPED_ATOMIC_SCHEMA_ROLLBACK_PASS'
local_sql < "$candidate" > "$work/migration-install.log" 2>&1 || { echo 'PRODUCTION_SHAPED_DORMANT_INSTALL_FAILED'; exit 1; }
if [ "$candidate_profile" = restaurant ]; then
local_sql > "$work/verify.log" 2>&1 <<'SQL'
do $check$ begin
  if not exists(select 1 from public.custom_restaurant_writer_release_guard where version=1)
     or not exists(select 1 from public.custom_restaurant_checkout_release_guard where version=1) then
    raise exception 'INCOMPLETE_INSTALL';
  end if;
  if exists(select 1 from public.tenant_feature_subscriptions where feature_code='custom_restaurant_franchise')
     or exists(select 1 from public.custom_restaurant_order_state)
     or exists(select 1 from public.custom_restaurant_food_tickets) then
    raise exception 'UNEXPECTED_ACTIVATION';
  end if;
  if has_function_privilege('anon','public.custom_restaurant_complete_payment_v1(uuid,uuid,uuid,uuid,jsonb,text,integer)','EXECUTE')
     or has_table_privilege('authenticated','public.custom_restaurant_order_state','INSERT') then
    raise exception 'UNEXPECTED_PUBLIC_PRIVILEGE';
  end if;
end $check$;
SQL
elif [ "$candidate_profile" = pos118 ]; then
local_sql > "$work/verify.log" 2>&1 <<'SQL'
do $check$ begin
  if to_regclass('public.pos118_custom_food_policy') is null
     or to_regclass('public.pos118_custom_ingredient_prices') is null
     or to_regprocedure('app.validate_pos118_custom_ingredient_price_scope()') is null then
    raise exception 'POS118_INCOMPLETE_INSTALL';
  end if;
  if exists(select 1 from public.pos118_custom_food_policy)
     or exists(select 1 from public.pos118_custom_ingredient_prices) then
    raise exception 'POS118_UNEXPECTED_ACTIVATION';
  end if;
  if (select count(*) from pg_class where oid in ('public.pos118_custom_food_policy'::regclass,'public.pos118_custom_ingredient_prices'::regclass) and relrowsecurity) <> 2 then
    raise exception 'POS118_RLS_MISSING';
  end if;
  if has_table_privilege('anon','public.pos118_custom_food_policy','SELECT,INSERT,UPDATE,DELETE,TRUNCATE,REFERENCES,TRIGGER')
     or has_table_privilege('authenticated','public.pos118_custom_food_policy','SELECT,INSERT,UPDATE,DELETE,TRUNCATE,REFERENCES,TRIGGER')
     or has_table_privilege('anon','public.pos118_custom_ingredient_prices','SELECT,INSERT,UPDATE,DELETE,TRUNCATE,REFERENCES,TRIGGER')
     or has_table_privilege('authenticated','public.pos118_custom_ingredient_prices','SELECT,INSERT,UPDATE,DELETE,TRUNCATE,REFERENCES,TRIGGER')
     or has_function_privilege('anon','app.validate_pos118_custom_ingredient_price_scope()','EXECUTE')
     or has_function_privilege('authenticated','app.validate_pos118_custom_ingredient_price_scope()','EXECUTE') then
    raise exception 'POS118_UNEXPECTED_PUBLIC_PRIVILEGE';
  end if;
  if not has_table_privilege('service_role','public.pos118_custom_food_policy','SELECT')
     or has_table_privilege('service_role','public.pos118_custom_food_policy','INSERT,UPDATE,DELETE,TRUNCATE')
     or not has_table_privilege('service_role','public.pos118_custom_ingredient_prices','SELECT')
     or not has_table_privilege('service_role','public.pos118_custom_ingredient_prices','INSERT')
     or not has_table_privilege('service_role','public.pos118_custom_ingredient_prices','UPDATE')
     or has_table_privilege('service_role','public.pos118_custom_ingredient_prices','DELETE,TRUNCATE')
     or not exists(select 1 from pg_trigger where tgrelid='public.pos118_custom_ingredient_prices'::regclass and tgname='pos118_custom_ingredient_price_scope' and not tgisinternal and tgenabled='O')
     or strpos(pg_get_functiondef('app.enqueue_kitchen_order(uuid,uuid,uuid,text,text,uuid[])'::regprocedure),'POS-118 only, independent of printer readiness')=0 then
    raise exception 'POS118_SCOPE_OR_PRIVILEGE_MISSING';
  end if;
  if to_regclass('public.pos118_food_order_origin') is null or to_regclass('app.pos118_food_tx_context') is null
     or to_regprocedure('public.create_pos118_food_order_tx(uuid,jsonb)') is null
     or to_regprocedure('public.replace_pos118_food_order_tx(uuid,jsonb)') is null then
    raise exception 'POS118_ORIGIN_OR_EDIT_MISSING';
  end if;
  if exists(select 1 from public.pos118_food_order_origin) or exists(select 1 from app.pos118_food_tx_context)
     or has_table_privilege('authenticated','public.pos118_food_order_origin','SELECT,INSERT,UPDATE,DELETE')
     or has_table_privilege('anon','public.pos118_food_order_origin','SELECT,INSERT,UPDATE,DELETE')
     or has_table_privilege('service_role','public.pos118_food_order_origin','INSERT,UPDATE,DELETE')
     or has_table_privilege('service_role','app.pos118_food_tx_context','SELECT,INSERT,UPDATE,DELETE')
     or has_table_privilege('authenticated','app.pos118_food_tx_context','SELECT,INSERT,UPDATE,DELETE')
     or has_function_privilege('anon','public.create_pos118_food_order_tx(uuid,jsonb)','EXECUTE')
     or has_function_privilege('authenticated','public.create_pos118_food_order_tx(uuid,jsonb)','EXECUTE')
     or has_function_privilege('anon','public.replace_pos118_food_order_tx(uuid,jsonb)','EXECUTE')
     or has_function_privilege('authenticated','public.replace_pos118_food_order_tx(uuid,jsonb)','EXECUTE')
     or not has_function_privilege('service_role','public.create_pos118_food_order_tx(uuid,jsonb)','EXECUTE')
     or not has_function_privilege('service_role','public.replace_pos118_food_order_tx(uuid,jsonb)','EXECUTE')
     or not has_table_privilege('service_role','public.pos118_food_order_origin','SELECT')
     or not exists(select 1 from pg_trigger where tgrelid='public.orders'::regclass and tgname='pos118_food_order_origin' and not tgisinternal and tgenabled='O')
     or strpos(pg_get_functiondef('app.enforce_non_delivery_catalog_unit_price()'::regprocedure),'app.suphalak_wholesale_permit_v1')=0 then
    raise exception 'POS118_ORIGIN_SECURITY_OR_WHOLESALE_REGRESSION';
  end if;
  if to_regprocedure('app.pos118_catalog_surcharge_for_order(uuid,uuid,uuid,uuid,text)') is null
     or to_regprocedure('app.validate_pos118_catalog_notes_update()') is null then
    raise exception 'POS118_CATALOG_GUARD_MISSING';
  end if;
  if not exists(select 1 from pg_proc where oid='app.pos118_catalog_surcharge_for_order(uuid,uuid,uuid,uuid,text)'::regprocedure and prosecdef)
     or has_function_privilege('anon','app.pos118_catalog_surcharge_for_order(uuid,uuid,uuid,uuid,text)','EXECUTE')
     or not has_function_privilege('authenticated','app.pos118_catalog_surcharge_for_order(uuid,uuid,uuid,uuid,text)','EXECUTE')
     or not has_function_privilege('service_role','app.pos118_catalog_surcharge_for_order(uuid,uuid,uuid,uuid,text)','EXECUTE')
     or has_function_privilege('anon','app.validate_pos118_catalog_notes_update()','EXECUTE')
     or has_function_privilege('authenticated','app.validate_pos118_catalog_notes_update()','EXECUTE')
     or has_function_privilege('service_role','app.validate_pos118_catalog_notes_update()','EXECUTE')
     or not exists(select 1 from pg_trigger where tgrelid='public.order_items'::regclass and tgname='pos118_catalog_notes_price_guard' and not tgisinternal and tgenabled='O')
     or not exists(select 1 from pg_trigger where tgrelid='public.order_items'::regclass and tgfoid='app.enforce_non_delivery_catalog_unit_price()'::regprocedure and not tgisinternal and tgenabled='O')
     or strpos(pg_get_functiondef('app.enforce_non_delivery_catalog_unit_price()'::regprocedure),'pos118_catalog_surcharge_for_order')=0 then
    raise exception 'POS118_CATALOG_GUARD_SCOPE_OR_PRIVILEGE_MISSING';
  end if;
end $check$;
SQL
else
local_sql > "$work/verify.log" 2>&1 <<'SQL'
do $check$
declare tbl text; fn text; rel regclass; proc regprocedure; populated boolean;
begin
  foreach tbl in array array[
    'public.pos118_custom_ingredient_prices',
    'public.pos118_menu_choice_policies',
    'app.pos118_order_line_permits_v1',
    'app.pos118_lifecycle_permits_v1',
    'app.pos118_takeaway_replacements_v1',
    'app.pos118_full_cash_refund_approvals_v1',
    'app.pos118_full_cash_refunds_v1',
    'app.pos118_refund_pin_limits_v1',
    'app.pos118_refund_reservations_v1',
    'app.pos118_refund_recovery_claims_v1',
    'app.pos118_kitchen_event_permits_v1',
    'app.pos118_kitchen_line_v1',
    'app.pos118_unpaid_recovery_audit_v1',
    'app.pos118_direct_food_confirmation_v1',
    'app.pos118_direct_food_cancel_audit_v1',
    'app.pos118_manual_transfer_confirmations_v1'
  ] loop
    rel:=to_regclass(tbl);
    if rel is null or not exists(select 1 from pg_class where oid=rel and relrowsecurity)
      or has_table_privilege('anon',rel,'SELECT,INSERT,UPDATE,DELETE,TRUNCATE,REFERENCES,TRIGGER')
      or has_table_privilege('authenticated',rel,'SELECT,INSERT,UPDATE,DELETE,TRUNCATE,REFERENCES,TRIGGER') then
        raise exception 'POS118_DIRECT_TABLE_SCOPE_OR_RLS_FAILED';
    end if;
    execute format('select exists(select 1 from %s)',rel) into populated;
    if populated then raise exception 'POS118_DIRECT_UNEXPECTED_ACTIVATION'; end if;
  end loop;
  foreach fn in array array[
    'public.pos118_create_direct_food_order_v1(uuid,uuid,text,uuid,jsonb,bigint,bigint)',
    'public.pos118_recover_direct_food_create_v1(uuid,uuid,text,uuid,jsonb,bigint,bigint)',
    'public.pos118_recover_legacy_order_v1(uuid,uuid,uuid,text,uuid,jsonb,bigint,bigint)',
    'public.pos118_cash_pay_for_order_v1(uuid,uuid,uuid,bigint,bigint)',
    'public.pos118_direct_cash_pay_v1(uuid,uuid,uuid,bigint,bigint)',
    'public.pos118_cancel_direct_food_order_v1(uuid,uuid,uuid,bigint,text,boolean,boolean,text)',
    'public.pos118_confirm_manual_transfer_v1(uuid,uuid,uuid,bigint,bigint,text,boolean)',
    'public.pos118_list_orphaned_unpaid_with_food_v1(uuid)',
    'public.pos118_shift_close_preview_v1(uuid)'
  ] loop
    proc:=to_regprocedure(fn);
    if proc is null or has_function_privilege('anon',proc,'EXECUTE')
      or has_function_privilege('authenticated',proc,'EXECUTE')
      or not has_function_privilege('service_role',proc,'EXECUTE')
      or exists(select 1 from pg_proc where oid=proc and prosecdef) then
        raise exception 'POS118_DIRECT_RPC_SCOPE_FAILED';
    end if;
  end loop;
  if has_table_privilege('service_role','app.pos118_direct_food_confirmation_v1','UPDATE,DELETE,TRUNCATE')
     or has_table_privilege('service_role','app.pos118_manual_transfer_confirmations_v1','UPDATE,DELETE,TRUNCATE')
     or has_table_privilege('service_role','app.pos118_direct_food_cancel_audit_v1','UPDATE,DELETE,TRUNCATE') then
    raise exception 'POS118_DIRECT_AUDIT_IMMUTABILITY_FAILED';
  end if;
end $check$;
SQL
echo 'POS118_DIRECT_DORMANT_RLS_RPC_ACL_PASS'
fi
echo 'PRODUCTION_SHAPED_DORMANT_SCHEMA_INSTALL_PASS'
echo 'Schema-only rehearsal; not production data, full role-membership equivalence, load, or physical UAT.'
