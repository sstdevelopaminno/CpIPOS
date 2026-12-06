#!/usr/bin/env bash
# Generate local migration files only. Never link, push, repair, or connect to a database.
set -euo pipefail
cd "$(git rev-parse --show-toplevel)"
unset SUPABASE_ACCESS_TOKEN SUPABASE_DB_PASSWORD DATABASE_URL PGHOST PGHOSTADDR PGDATABASE PGSERVICE PGPASSWORD
test ! -e supabase/.temp/project-ref || { echo 'Refuse linked checkout; use a fresh clone.' >&2; exit 2; }
cli=(npx --yes supabase@2.122.1)
"${cli[@]}" --version
"${cli[@]}" migration new --help >/dev/null
make_migration(){
 local name="$1";shift
 if compgen -G "supabase/migrations/*_${name}.sql" >/dev/null; then echo "Already exists: $name" >&2;exit 3;fi
 "${cli[@]}" migration new "$name"
 local matches=(supabase/migrations/*_"$name".sql)
 test "${#matches[@]}" = 1 && test -f "${matches[0]}" && test ! -s "${matches[0]}"
 local path="${matches[0]}"
 printf '%s\n' 'begin;' "set local lock_timeout='3s';" >"$path"
 cat "$@" >>"$path"
 printf '\ncommit;\n' >>"$path"
 sha256sum "$path"
}
make_migration rw_catalog_batch_registry_v1 docs/sql/release/rw-catalog-batch-registry.sql
# PostgreSQL enum ADD VALUE must commit before writers can use the value.
sleep 1
name=rw_transfer_receipt_enum_v1
if compgen -G "supabase/migrations/*_${name}.sql" >/dev/null;then exit 3;fi
"${cli[@]}" migration new "$name"
files=(supabase/migrations/*_"$name".sql)
test "${#files[@]}" = 1 && test -f "${files[0]}" && test ! -s "${files[0]}"
cp docs/sql/rw-live-transfer-enum-candidate.sql "${files[0]}"
sha256sum "${files[0]}"
sleep 1
make_migration rw_live_transfer_execution_v1 docs/sql/rw-live-transfer-movement-guard-candidate.sql docs/sql/rw-live-transfer-execution-candidate.sql
echo 'LOCAL_MIGRATION_FILES_GENERATED_NO_DATABASE_CONNECTION'
