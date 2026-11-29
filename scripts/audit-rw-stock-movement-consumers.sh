#!/usr/bin/env bash
set -euo pipefail
# Inventory only: matching path, line and keyword; never output source contents.
# Hits require manual classification; no-hit is not evidence of compatibility.
git rev-parse --show-toplevel >/dev/null
pattern='stock_movement(s|_type)?|StockMovement(Type)?|stockMovement(Type)?|movement_type|movementType|sale_deduction|sale_void_restore|manual_adjustment|rw_transfer_receipt'
set +e
matches=$(git grep -n -I -o -E "$pattern" -- '*.ts' '*.tsx' '*.js' '*.jsx' '*.mjs' '*.sql' '*.kt' '*.java' '*.cs' '*.swift' '*.dart' '*.go' '*.rs' '*.py' '*.json' ':!**/package-lock.json' ':!**/node_modules/**')
rc=$?
set -e
if [[ $rc -gt 1 ]]; then exit "$rc"; fi
if [[ $rc -eq 1 ]]; then
  echo 'RW_CONSUMER_SCAN_EMPTY: manual inventory still required.'
  exit 1
fi
printf '%s\n' "$matches" | sort -u
printf 'RW_CONSUMER_SCAN_MATCHES=%s\n' "$(printf '%s\n' "$matches" | sort -u | wc -l)"
echo 'RW_CONSUMER_SCAN_REVIEW_REQUIRED: classify consumer behavior before release.'
