#!/usr/bin/env bash
# ADMIN-OPERATED, trusted local machine only. Never run in a public PR runner.
# Pre-existing authorized PGUSER / secure PGPASSFILE; no new role or grant.
set -euo pipefail
set +x
umask 077
test "$#" = 1 || { echo "Usage: bash scripts/ops/prepare-pos118-private-schema-export.sh /private/path/bundle.json"; exit 1; }
output="$1"
test ! -e "$output" || { echo PRIVATE_EXPORT_OUTPUT_ALREADY_EXISTS; exit 1; }
test -n "${PGUSER:-}" && test -n "${PGPASSFILE:-}" && test -f "$PGPASSFILE" || { echo PRIVATE_EXPORT_EXISTING_ADMIN_AUTH_REQUIRED; exit 1; }
unset PGHOSTADDR PGSERVICE PGSERVICEFILE PGPASSWORD PGDATABASE PGOPTIONS PGSSLCERT PGSSLKEY PGSSLROOTCERT PGSSLMODE PGSSLCRL PGSSLCRLDIR
export PGHOST=db.deejlitaivfnsbwqdugy.supabase.co PGPORT=5432 PGDATABASE=postgres PGSSLMODE=verify-full PGSSLROOTCERT=system PGCONNECT_TIMEOUT=10
export PGOPTIONS="-c default_transaction_read_only=on -c statement_timeout=15000 -c lock_timeout=2000"
client=/usr/lib/postgresql/17/bin
test -x "$client/psql" && test -x "$client/pg_dump" && test -x "$client/pg_restore" || { echo PG17_CLIENT_REQUIRED; exit 1; }
work="$(mktemp -d)"
trap 'rm -rf "$work"' EXIT
version="$("$client/psql" -XAt -w -v ON_ERROR_STOP=1 -c "SELECT current_setting('server_version_num') WHERE current_setting('transaction_read_only')='on' AND current_database()='postgres'" 2>"$work/auth.err")" || { echo PRIVATE_EXPORT_READONLY_AUTH_FAILED; exit 1; }
[[ "$version" =~ ^17[0-9]{4}$ ]] || { echo PRIVATE_EXPORT_READONLY_AUTH_FAILED; exit 1; }
test "$("$client/psql" -XAt -w -v ON_ERROR_STOP=1 -c "select case when not exists(select 1 from pg_foreign_server) and not exists(select 1 from pg_subscription) then 1 else 0 end" 2>"$work/foreign.err")" = 1 || { echo PRIVATE_EXPORT_EXTERNAL_CONNECTION_UNVERIFIABLE; exit 1; }
"$client/psql" -XAt -w -v ON_ERROR_STOP=1 -c "select coalesce(json_agg(rolname order by rolname),'[]'::json) from pg_roles where left(rolname,3)<>'pg_' and rolname<>'postgres'" > "$work/roles.json" 2>"$work/roles.err" || { echo PRIVATE_EXPORT_ROLE_NAMES_FAILED; exit 1; }
timeout 90 "$client/pg_dump" -w --schema-only --format=custom --no-publications --no-subscriptions --lock-wait-timeout=2s --file="$work/schema.dump" > "$work/dump.out" 2>"$work/dump.err" || { echo PRIVATE_EXPORT_SCHEMA_CAPTURE_FAILED; exit 1; }
unset PGHOST PGPORT PGDATABASE PGUSER PGPASSFILE PGOPTIONS PGSSLMODE PGSSLROOTCERT PGCONNECT_TIMEOUT
"$client/pg_restore" --list "$work/schema.dump" > "$work/toc" 2>"$work/toc.err" || { echo PRIVATE_EXPORT_TOC_FAILED; exit 1; }
python3 scripts/qa/pos118-private-schema-bundle.py pack "$work/schema.dump" "$work/roles.json" "$work/toc" "$version" "$output"
