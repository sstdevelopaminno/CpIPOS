#!/usr/bin/env bash
set -euo pipefail
# Both processes connect ONLY to the GitHub Actions synthetic Postgres.
test "${PGDATABASE:-}" = optical_scratch
tmp="$(mktemp -d)"
trap 'rm -rf "$tmp"' EXIT
# Payment transaction obtains the bin lock, then waits for reversal to acquire
# its product lock. FK KEY SHARE must remain compatible with that lock.
PGAPPNAME=optical-sale-lock-qa psql -v ON_ERROR_STOP=1 >"$tmp/sale.log" 2>&1 <<'SQL' &
begin;
select set_config('request.jwt.claim.role','service_role',true);
set local role service_role;
select id from public.optical_stock_bins where product_id='00000000-0000-4000-8000-000000000203' for update;
select pg_sleep(3);
select * from public.optical_complete_cash_tender_v1('00000000-0000-4000-8000-000000000001','00000000-0000-4000-8000-000000000012','00000000-0000-4000-8000-000000007008','00000000-0000-4000-8000-000000000103','qa-sibling-tender-002',1000,1500);
commit;
SQL
sale=$!
ready=0
for i in $(seq 1 50); do
 if [ "$(psql -Atc "select count(*) from pg_stat_activity where application_name='optical-sale-lock-qa' and wait_event='PgSleep'")" = 1 ]; then ready=1; break; fi
 sleep 0.1
done
if [ "$ready" != 1 ]; then cat "$tmp/sale.log"; wait "$sale" || true; exit 1; fi
PGAPPNAME=optical-reversal-lock-qa psql -v ON_ERROR_STOP=1 >"$tmp/reversal.log" 2>&1 <<'SQL' &
set role service_role;
select public.optical_record_full_cash_reversal_v1('00000000-0000-4000-8000-000000000001','00000000-0000-4000-8000-000000000012','00000000-0000-4000-8000-000000000402','00000000-0000-4000-8000-000000007007','00000000-0000-4000-8000-000000000103','00000000-0000-4000-8000-000000009904','qa-sibling-refund-001',1000,'QA return','QA receipt',true,true);
SQL
reversal=$!
rc=0
wait "$sale" || rc=1
wait "$reversal" || rc=1
cat "$tmp/sale.log" "$tmp/reversal.log"
test "$rc" = 0
psql -v ON_ERROR_STOP=1 <<'SQL'
do $$
begin
 if (select on_hand from public.optical_stock_bins where product_id='00000000-0000-4000-8000-000000000203')<>2
 or (select count(*) from public.payments where branch_id='00000000-0000-4000-8000-000000000012')<>2
 or (select count(*) from public.optical_cash_reversals where branch_id='00000000-0000-4000-8000-000000000012')<>1
 or (select count(*) from public.optical_cash_reversal_stock where branch_id='00000000-0000-4000-8000-000000000012')<>1
 or (select consumed_at from public.manager_pin_approvals where id='00000000-0000-4000-8000-000000009904') is null
 then raise exception 'concurrent sale/reversal invariant failed';end if;
end $$;
select 'optical_concurrent_sale_reversal_scratch_passed' as result;
SQL
