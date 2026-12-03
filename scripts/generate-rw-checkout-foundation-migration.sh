#!/usr/bin/env bash
# Generate a tracked migration locally; NEVER link/push/apply or reset a database.
set -euo pipefail
cd "$(git rev-parse --show-toplevel)"
command -v supabase >/dev/null || { echo 'Supabase CLI required' >&2;exit 1; }
test -z "$(git status --porcelain -- supabase/migrations)"
supabase --version
supabase migration new --help >/dev/null
supabase migration new rw_checkout_foundation_dormant
mapfile -t files < <(git ls-files --others --exclude-standard supabase/migrations/)
test "${#files[@]}" = 1
file="${files[0]}"
[[ "$file" =~ ^supabase/migrations/([0-9]{14})_rw_checkout_foundation_dormant\.sql$ ]]
[[ "${BASH_REMATCH[1]}" > "20261203024550" ]]
cp docs/sql/release/rw-checkout-foundation-install.sql "$file"
cmp docs/sql/release/rw-checkout-foundation-install.sql "$file"
printf 'Generated %s; review, full local replay and advisors required. Not applied.\n' "$file"
