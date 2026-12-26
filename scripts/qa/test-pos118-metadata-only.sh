#!/usr/bin/env bash
# No connection/config input or live credentials. Container has no network.
set -euo pipefail
umask 077
image='supabase/postgres:17.6.1.121@sha256:69e57a409628a809e3778a4d176eb97e32d7c961131ac025b77ad094c0b2d49e'
work="$(mktemp -d)"
container="cpi-metadata-fixture-$RANDOM-$$"
trap 'docker rm -f "$container" >/dev/null 2>&1 || true; rm -rf "$work"' EXIT
# Only a fresh container; no host volumes, host port, networking, or DB secrets.
docker run --rm -d --network none --name "$container" -e POSTGRES_PASSWORD=synthetic-test-only "$image" >/dev/null
ready=0
for i in {1..120}; do
  if docker exec "$container" pg_isready -h 127.0.0.1 -U postgres >/dev/null 2>&1; then
    ready=$((ready+1)); [ "$ready" -ge 3 ] && break
  else ready=0; fi
  sleep 1
done
test "$ready" -ge 3 || { echo METADATA_FIXTURE_NOT_READY; exit 1; }
docker exec "$container" createdb -U postgres -T template0 cpi_metadata_fixture >/dev/null
admin() { docker exec -i "$container" psql -Xq -v ON_ERROR_STOP=1 -U postgres -d cpi_metadata_fixture "$@"; }
probe() { docker exec -i -e PGPASSWORD=synthetic-probe-only "$container" psql -h 127.0.0.1 -XAtq -v ON_ERROR_STOP=1 -U cpi_metadata_probe -d cpi_metadata_fixture "$@"; }
admin < docs/sql/tests/pos118-metadata-only-fixture.sql >"$work/setup.log" 2>&1 || { echo METADATA_FIXTURE_SETUP_FAILED; exit 1; }
snapshot() {
  probe < scripts/qa/pos118-metadata-only-probe.sql >"$1" 2>"$work/probe.err" || { echo METADATA_PROBE_FAILED; grep -E '^(psql:|ERROR:|FATAL:|LINE |HINT:|CONTEXT:)' "$work/probe.err" | head -12 || true; exit 1; }
  python3 - "$1" <<'PY'
import json,sys
from pathlib import Path
data=Path(sys.argv[1]).read_text()
obj=json.loads(data)
assert obj['format']=='cpi-metadata-prototype-v2'
assert len(obj['objects'])>=12
assert {'default_acl','inheritance','sequence_owner'} <= {entry[0] for entry in obj['objects']}
assert 'SYNTHETIC_ROW_NOT_METADATA' not in data
assert 'SYNTHETIC_INTERNAL_ROW_NOT_METADATA' not in data
PY
}
deny() {
  if probe -c "$1" >"$work/deny.log" 2>&1; then echo METADATA_ACCESS_UNEXPECTEDLY_ALLOWED; exit 1; fi
}
guard_deny() {
  if probe < scripts/qa/pos118-metadata-only-probe.sql >"$work/invalid.json" 2>"$work/invalid.err"; then echo METADATA_GUARD_UNEXPECTEDLY_ALLOWED; exit 1; fi
  grep -Eq 'METADATA_PROBE_(IDENTITY|DATA_OR_DEFINER_ACCESS)_REJECTED' "$work/invalid.err"
}
snapshot "$work/base.json"
# Benchmark selected catalog projection against a real schema-only dump/restore
# in the same disposable container. Both databases are synthetic and empty of
# real data. Database-level ACLs are re-created explicitly, not silently ignored.
docker exec "$container" pg_dump -U postgres --schema-only --format=custom cpi_metadata_fixture > "$work/fixture.dump"
docker exec "$container" createdb -U postgres -T template0 cpi_metadata_fixture_restore >/dev/null
docker exec -i "$container" psql -Xq -v ON_ERROR_STOP=1 -U postgres -d cpi_metadata_fixture_restore -c 'REVOKE CREATE,TEMP ON DATABASE cpi_metadata_fixture_restore FROM PUBLIC' >/dev/null
docker exec -i "$container" pg_restore -U postgres --exit-on-error -d cpi_metadata_fixture_restore < "$work/fixture.dump" > "$work/restore.log" 2>&1 || { echo METADATA_BENCHMARK_RESTORE_FAILED; exit 1; }
docker exec -i -e PGPASSWORD=synthetic-probe-only "$container" psql -h 127.0.0.1 -XAtq -v ON_ERROR_STOP=1 -U cpi_metadata_probe -d cpi_metadata_fixture_restore < scripts/qa/pos118-metadata-only-probe.sql > "$work/restored.json" 2> "$work/restore-probe.err" || { echo METADATA_BENCHMARK_PROBE_FAILED; grep -E '^(psql:|ERROR:|FATAL:|LINE |HINT:|CONTEXT:)' "$work/restore-probe.err" | head -12 || true; exit 1; }
if ! cmp -s "$work/base.json" "$work/restored.json"; then
  echo METADATA_BENCHMARK_PROJECTION_MISMATCH
  # Synthetic fixture only: report differing object/field identities, never values.
  python3 - "$work/base.json" "$work/restored.json" <<'PY'
import json,sys
from pathlib import Path
a,b=({(k,i):d for k,i,d in json.loads(Path(p).read_text())['objects']} for p in sys.argv[1:])
for key in sorted(set(a)|set(b)):
    if key not in a or key not in b:
        print('SYNTHETIC_COVERAGE_DIFF', *key)
    elif a[key]!=b[key]:
        print('SYNTHETIC_FIELD_DIFF', *key, ','.join(k for k in sorted(set(a[key])|set(b[key])) if a[key].get(k)!=b[key].get(k)))
PY
  exit 1
fi
test "$(docker exec "$container" psql -XAtq -U postgres -d cpi_metadata_fixture_restore -c 'SELECT (SELECT count(*) FROM public.synthetic_orders)+(SELECT count(*) FROM app.synthetic_internal)')" = 0
echo METADATA_SYNTHETIC_SCHEMA_DUMP_RESTORE_PROJECTION_PASS
snapshot "$work/repeat.json"
cmp -s "$work/base.json" "$work/repeat.json"
echo METADATA_DETERMINISTIC_PASS
deny "SELECT * FROM public.synthetic_orders"
deny "SELECT * FROM app.synthetic_internal"
deny "INSERT INTO app.synthetic_internal VALUES (2,'not allowed')"
deny "CREATE TABLE app.not_allowed (id integer)"
deny "SELECT app.synthetic_definer()"
echo METADATA_ROW_AND_DDL_DENIAL_PASS
admin -c "UPDATE public.synthetic_orders SET note='changed row only'; INSERT INTO app.synthetic_internal VALUES (2,'more rows')" >/dev/null
snapshot "$work/after-rows.json"
cmp -s "$work/base.json" "$work/after-rows.json"
echo METADATA_ROW_INDEPENDENCE_PASS
changed() {
  admin -c "$1" >/dev/null
  snapshot "$work/changed.json"
  if cmp -s "$work/base.json" "$work/changed.json"; then echo METADATA_DRIFT_NOT_DETECTED; exit 1; fi
  admin -c "$2" >/dev/null
  snapshot "$work/reverted.json"
  cmp -s "$work/base.json" "$work/reverted.json"
}
changed "ALTER TABLE public.synthetic_orders ALTER COLUMN note SET NOT NULL" "ALTER TABLE public.synthetic_orders ALTER COLUMN note DROP NOT NULL"
changed "ALTER TABLE public.synthetic_orders DISABLE ROW LEVEL SECURITY" "ALTER TABLE public.synthetic_orders ENABLE ROW LEVEL SECURITY"
changed "ALTER POLICY synthetic_tenant ON public.synthetic_orders USING (true)" "ALTER POLICY synthetic_tenant ON public.synthetic_orders USING (false)"
changed "ALTER TABLE public.synthetic_orders DROP CONSTRAINT valid_note" "ALTER TABLE public.synthetic_orders ADD CONSTRAINT valid_note CHECK (length(note)<100)"
changed "DROP INDEX public.synthetic_orders_state_idx" "CREATE INDEX synthetic_orders_state_idx ON public.synthetic_orders (state)"
changed "ALTER TABLE public.synthetic_orders DISABLE TRIGGER synthetic_guard" "ALTER TABLE public.synthetic_orders ENABLE TRIGGER synthetic_guard"
changed "CREATE OR REPLACE FUNCTION app.synthetic_definer() RETURNS integer LANGUAGE sql SECURITY DEFINER SET search_path TO pg_catalog AS 'SELECT 2'" "CREATE OR REPLACE FUNCTION app.synthetic_definer() RETURNS integer LANGUAGE sql SECURITY DEFINER SET search_path TO pg_catalog AS 'SELECT 1'"
changed "CREATE OR REPLACE VIEW public.synthetic_open AS SELECT id FROM public.synthetic_orders WHERE state='paid'" "CREATE OR REPLACE VIEW public.synthetic_open AS SELECT id FROM public.synthetic_orders WHERE state='open'"
changed "GRANT SELECT ON public.synthetic_orders TO cpi_fixture_other" "REVOKE SELECT ON public.synthetic_orders FROM cpi_fixture_other"
changed "ALTER DEFAULT PRIVILEGES FOR ROLE postgres IN SCHEMA app GRANT INSERT ON TABLES TO cpi_fixture_other" "ALTER DEFAULT PRIVILEGES FOR ROLE postgres IN SCHEMA app REVOKE INSERT ON TABLES FROM cpi_fixture_other"
changed "ALTER TABLE app.synthetic_child NO INHERIT app.synthetic_parent_a; ALTER TABLE app.synthetic_child INHERIT app.synthetic_parent_b" "ALTER TABLE app.synthetic_child NO INHERIT app.synthetic_parent_b; ALTER TABLE app.synthetic_child INHERIT app.synthetic_parent_a"
changed "ALTER SEQUENCE app.synthetic_owned_seq OWNED BY NONE" "ALTER SEQUENCE app.synthetic_owned_seq OWNED BY app.synthetic_internal.id"
echo METADATA_DEFAULT_ACL_AND_TOPOLOGY_DRIFT_PASS
# ACL NULL and explicit default can differ; function privilege drift uses
# already explicit ACL from fixture, while table grant/revoke is checked below.
echo METADATA_SCHEMA_DRIFT_COVERAGE_PASS
admin -c "GRANT SELECT(note) ON public.synthetic_orders TO cpi_metadata_probe" >/dev/null
guard_deny
admin -c "REVOKE SELECT(note) ON public.synthetic_orders FROM cpi_metadata_probe; GRANT SELECT ON app.synthetic_internal TO cpi_metadata_probe" >/dev/null
guard_deny
admin -c "REVOKE SELECT ON app.synthetic_internal FROM cpi_metadata_probe; GRANT EXECUTE ON FUNCTION app.synthetic_definer() TO cpi_metadata_probe" >/dev/null
guard_deny
admin -c "REVOKE EXECUTE ON FUNCTION app.synthetic_definer() FROM cpi_metadata_probe; GRANT cpi_fixture_other TO cpi_metadata_probe" >/dev/null
guard_deny
admin -c "REVOKE cpi_fixture_other FROM cpi_metadata_probe; ALTER ROLE cpi_metadata_probe BYPASSRLS" >/dev/null
guard_deny
admin -c "ALTER ROLE cpi_metadata_probe NOBYPASSRLS" >/dev/null
echo METADATA_FAIL_CLOSED_PRIVILEGE_PASS
echo METADATA_ONLY_PROTOTYPE_PASS_NOT_LIVE_SCHEMA_GATE
