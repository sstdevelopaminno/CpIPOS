#!/usr/bin/env bash
# Generate a tracked migration locally; NEVER link/push/apply or reset a database.
set -euo pipefail
cd "$(git rev-parse --show-toplevel)"
command -v supabase >/dev/null || { echo 'Supabase CLI required' >&2;exit 1; }
test -z "$(git status --porcelain -- supabase/migrations)"
# Already generated and tracked: prevent a second migration for the same tables.
if git ls-files 'supabase/migrations/*_rw_checkout_foundation_dormant.sql' | grep -q .; then
 echo 'Dormant foundation migration already tracked; verify payload instead.' >&2
 exit 1
fi
supabase --version
supabase migration new --help >/dev/null
supabase migration new rw_checkout_foundation_dormant
mapfile -t files < <(git ls-files --others --exclude-standard supabase/migrations/)
test "${#files[@]}" = 1
file="${files[0]}"
[[ "$file" =~ ^supabase/migrations/([0-9]{14})_rw_checkout_foundation_dormant\.sql$ ]]
version="${BASH_REMATCH[1]}"
# Keep the live-history floor from the read-only 2026-12-03 audit.
# Also compare the latest tracked version; never repair/reorder history.
latest="$(git ls-files supabase/migrations/ | sed -nE 's@^supabase/migrations/([0-9]{12,17})_.*\.sql$@\1@p' | LC_ALL=C sort | tail -1)"
[[ "$version" > "20261203024550" ]]
[[ -n "$latest" && "$version" > "$latest" ]]
cp docs/sql/release/rw-checkout-foundation-install.sql "$file"
cmp docs/sql/release/rw-checkout-foundation-install.sql "$file"
printf 'Generated %s; review, full local replay and advisors required. Not applied.\n' "$file"
