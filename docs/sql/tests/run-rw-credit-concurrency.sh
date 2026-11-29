#!/usr/bin/env bash
set -euo pipefail
test "${PGHOST:-}" = "127.0.0.1"
test "${PGDATABASE:-}" = "rw_warehouse_test"
PSQL=(psql -X -v ON_ERROR_STOP=1)
"${PSQL[@]}" -f docs/sql/tests/rw-credit-concurrency-fixture.sql
PGAPPNAME=rw_credit_first "${PSQL[@]}" <<'SQL' &
begin;
set local role service_role;
select public.rw_sale_test_candidate('00000000-0000-0000-0000-000000000001','00000000-0000-0000-0000-000000000011','00000000-0000-0000-0000-000000000031','00000000-0000-0000-0000-000000000817','00000000-0000-0000-0000-000000000816','credit',(now() at time zone 'Asia/Bangkok')::date+30,'[{"product_id":"00000000-0000-0000-0000-000000000812","quantity":2,"unit":"piece"}]',null);
select pg_sleep(8);
commit;
SQL
first=$!
second=""
trap 'kill "$first" "$second" 2>/dev/null || true' EXIT
ready=0
for attempt in {1..50}; do
  if [[ "$("${PSQL[@]}" -Atc "select count(*) from pg_stat_activity where application_name='rw_credit_first' and wait_event='PgSleep'")" = "1" ]]; then ready=1; break; fi
  sleep 0.1
done
test "$ready" = "1"
PGAPPNAME=rw_credit_second "${PSQL[@]}" <<'SQL' &
set role service_role;
do $test$ begin
 begin
  perform public.rw_sale_test_candidate('00000000-0000-0000-0000-000000000001','00000000-0000-0000-0000-000000000811','00000000-0000-0000-0000-000000000031','00000000-0000-0000-0000-000000000818','00000000-0000-0000-0000-000000000816','credit',(now() at time zone 'Asia/Bangkok')::date+30,'[{"product_id":"00000000-0000-0000-0000-000000000813","quantity":2,"unit":"piece"}]',null);
  raise exception 'EXPECTED_CREDIT_LIMIT_FAILURE';
 exception when others then if sqlerrm<>'CREDIT_LIMIT_EXCEEDED' then raise;end if;end;
end $test$;
SQL
second=$!
blocked=0
for attempt in {1..50}; do
  if [[ "$("${PSQL[@]}" -Atc "select count(*) from pg_stat_activity where application_name='rw_credit_second' and wait_event_type='Lock' and wait_event='advisory'")" = "1" ]]; then blocked=1; break; fi
  sleep 0.1
done
test "$blocked" = "1"
wait "$first"
wait "$second"
trap - EXIT
"${PSQL[@]}" <<'SQL'
do $test$ begin
 if (select count(*) from public.rw_sale_test_orders where tenant_id='00000000-0000-0000-0000-000000000001' and customer_id='00000000-0000-0000-0000-000000000816')<>1 then raise exception 'RW_CROSS_BRANCH_CREDIT_OVERSOLD';end if;
 if (select quantity_on_hand from public.ingredients where id='00000000-0000-0000-0000-000000000814')<>8 or
 (select quantity_on_hand from public.ingredients where id='00000000-0000-0000-0000-000000000815')<>10 then raise exception 'RW_CROSS_BRANCH_STOCK_MISMATCH';end if;
 if exists(select 1 from public.stock_movements where ref_table='rw_sale_test_orders' and ref_id='00000000-0000-0000-0000-000000000818') then raise exception 'RW_FAILED_CREDIT_MOVEMENT';end if;
end $test$;
select 'RW CROSS BRANCH CREDIT CONCURRENCY PASSED';
SQL
