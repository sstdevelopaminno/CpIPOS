#!/usr/bin/env bash
# Candidate packaging only. Run in an isolated checkout. Never link or push.
set -euo pipefail
cd "$(git rev-parse --show-toplevel)"
unset SUPABASE_ACCESS_TOKEN SUPABASE_DB_PASSWORD DATABASE_URL PGHOST PGHOSTADDR PGDATABASE PGSERVICE PGPASSWORD
test ! -e supabase/.temp/project-ref || { echo 'Refuse linked checkout' >&2; exit 2; }
cli=(npx --yes supabase@2.122.1)
"${cli[@]}" --version
generate(){
 local name="$1"; shift
 if compgen -G "supabase/migrations/*_${name}.sql" >/dev/null; then echo "Already registered: $name" >&2; exit 3; fi
 "${cli[@]}" migration new "$name" >&2
 local files=(supabase/migrations/*_"$name".sql)
 test "${#files[@]}" = 1 && test -f "${files[0]}" && test ! -s "${files[0]}"
 printf '%s\n' "${files[0]}"
}
enum="$(generate rw_warehouse_staff_role_v1)"
cp docs/sql/release/rw-warehouse-staff-role-enum-candidate.sql "$enum"
sleep 1
bundle="$(generate rw_inventory_session_and_stock_v1)"
{
 printf '%s\n' 'begin;' "set local lock_timeout='3s';"
 for file in rw-inventory-session-candidate.sql rw-warehouse-staff-auth-boundary-candidate.sql rw-warehouse-staff-role-fence-candidate.sql rw-inventory-approval-guard-candidate.sql rw-inventory-count-writer-candidate.sql rw-inventory-catalog-candidate.sql; do
  cat "docs/sql/release/$file"; printf '\n'
 done
 printf '%s\n' 'commit;'
} >"$bundle"
test "$enum" \< "$bundle"
sha256sum "$enum" "$bundle"
echo 'RW_690_LOCAL_CANDIDATE_PACKAGING_PASS'
