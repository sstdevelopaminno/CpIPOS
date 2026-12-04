#!/usr/bin/env bash
# Disposable PostgreSQL only; independent connections, never customer data.
set -euo pipefail
test "${PGHOST:-}" = "127.0.0.1"
test "${PGDATABASE:-}" = "rw_warehouse_test"
PSQL=(psql -X -v ON_ERROR_STOP=1)
"${PSQL[@]}" <<'SQL'
do $$ begin if current_database()<>'rw_warehouse_test' then raise exception 'DISPOSABLE_DATABASE_REQUIRED';end if;end $$;
insert into public.shifts values
('00000000-0000-0000-0000-000000000940','00000000-0000-0000-0000-000000000001','00000000-0000-0000-0000-000000000011','open'),
('00000000-0000-0000-0000-000000000941','00000000-0000-0000-0000-000000000001','00000000-0000-0000-0000-000000000011','open');
-- Even if legacy SD permits negative stock, the RW candidate must reject it.
insert into public.branch_inventory_settings values('00000000-0000-0000-0000-000000000001','00000000-0000-0000-0000-000000000011',true)
on conflict(tenant_id,branch_id) do update set allow_negative_stock=true;
update public.products set price=5,metadata='{"rw_wholesale_price":4,"rw_wholesale_min_pieces":6,"rw_pack_pieces":3,"rw_carton_pieces":6}',updated_at='2026-12-03T00:00:00Z' where id='00000000-0000-0000-0000-000000000041';
update public.ingredients set quantity_on_hand=8,avg_unit_cost=2.25 where id='00000000-0000-0000-0000-000000000051';
SQL
first=""; second=""; retry=""
cleanup(){ for pid in "$first" "$second" "$retry"; do if [[ -n "$pid" ]]; then kill "$pid" 2>/dev/null || true; fi; done; }
trap cleanup EXIT
PGAPPNAME=rw_checkout_first "${PSQL[@]}" <<'SQL' &
begin;
set local role service_role;
do $test$ declare r jsonb;begin
 r:=public.rw_canonical_cash_checkout_test('00000000-0000-0000-0000-000000000001','00000000-0000-0000-0000-000000000011','00000000-0000-0000-0000-000000000031','00000000-0000-0000-0000-000000000940','00000000-0000-0000-0000-000000000942','[{"product_id":"00000000-0000-0000-0000-000000000041","quantity":1,"unit":"carton","revision":"2026-12-03T00:00:00Z"}]',2400,2400,'wholesale');
 if r->>'duplicate'<>'false' then raise exception 'FIRST_NOT_NEW';end if;
end $test$;
select pg_sleep(8);
commit;
SQL
first=$!
ready=0
for attempt in {1..50}; do
 if [[ "$("${PSQL[@]}" -Atc "select count(*) from pg_stat_activity where application_name='rw_checkout_first' and wait_event='PgSleep'")" = 1 ]]; then ready=1; break; fi
 sleep 0.1
done
test "$ready" = 1
PGAPPNAME=rw_checkout_second "${PSQL[@]}" <<'SQL' &
set role service_role;
do $test$ begin
 begin
  perform public.rw_canonical_cash_checkout_test('00000000-0000-0000-0000-000000000001','00000000-0000-0000-0000-000000000011','00000000-0000-0000-0000-000000000031','00000000-0000-0000-0000-000000000941','00000000-0000-0000-0000-000000000943','[{"product_id":"00000000-0000-0000-0000-000000000041","quantity":1,"unit":"pack","revision":"2026-12-03T00:00:00Z"}]',1500,1500,'retail');
  raise exception 'EXPECTED_STOCK_FAILURE';
 exception when others then if sqlerrm<>'INSUFFICIENT_STOCK' then raise;end if;end;
end $test$;
SQL
second=$!
PGAPPNAME=rw_checkout_retry "${PSQL[@]}" <<'SQL' &
set role service_role;
do $test$ declare r jsonb;begin
 r:=public.rw_canonical_cash_checkout_test('00000000-0000-0000-0000-000000000001','00000000-0000-0000-0000-000000000011','00000000-0000-0000-0000-000000000031','00000000-0000-0000-0000-000000000940','00000000-0000-0000-0000-000000000942','[{"product_id":"00000000-0000-0000-0000-000000000041","quantity":1,"unit":"carton","revision":"2026-12-03T00:00:00Z"}]',2400,2400,'wholesale');
 if r->>'duplicate'<>'true' or (r->>'paid_minor')::bigint<>2400 then raise exception 'RETRY_NOT_IDEMPOTENT';end if;
end $test$;
SQL
retry=$!
blocked=0
for attempt in {1..50}; do
 if [[ "$("${PSQL[@]}" -Atc "select count(*) from pg_stat_activity s where s.application_name in ('rw_checkout_second','rw_checkout_retry') and s.wait_event_type='Lock' and exists(select 1 from pg_stat_activity f where f.application_name='rw_checkout_first' and f.pid=any(pg_blocking_pids(s.pid)))")" = 2 ]]; then blocked=1; break; fi
 sleep 0.1
done
test "$blocked" = 1
wait "$first"; first=""
wait "$second"; second=""
wait "$retry"; retry=""
trap - EXIT
"${PSQL[@]}" <<'SQL'
do $test$ declare oid uuid;begin
 select id into strict oid from public.orders where request_id='rw-test:00000000-0000-0000-0000-000000000942';
 if (select quantity_on_hand from public.ingredients where id='00000000-0000-0000-0000-000000000051')<>2
 or (select count(*) from public.orders where id=oid and status='completed' and grand_total=24 and paid_total=24)<>1
 or (select count(*) from public.order_items where order_id=oid and quantity=6 and unit_price=4 and line_total=24)<>1
 or (select count(*) from public.payments where order_id=oid and amount=24 and status='paid')<>1
 or (select count(*) from public.stock_movements where ref_table='orders' and ref_id=oid and movement_type='sale_deduction')<>1
 or (select coalesce(sum(quantity_delta),0) from public.stock_movements where ref_table='orders' and ref_id=oid and movement_type='sale_deduction')<>-6
 or exists(select 1 from public.orders where request_id='rw-test:00000000-0000-0000-0000-000000000943')
 or exists(select 1 from public.rw_canonical_test_quotes where request_key='rw-test:00000000-0000-0000-0000-000000000943')
 or exists(select 1 from public.rw_canonical_test_payment_links where request_key='rw-payment:00000000-0000-0000-0000-000000000943')
 then raise exception 'RW_CONCURRENT_RECONCILIATION_FAILED';end if;
end $test$;
-- Corrupt only the synthetic history within a transaction; replay must fail closed.
begin;
update public.stock_movements set quantity_delta=-5 where ref_table='orders' and ref_id=(select id from public.orders where request_id='rw-test:00000000-0000-0000-0000-000000000942') and movement_type='sale_deduction';
set local role service_role;
do $test$ begin
 begin
  perform public.rw_canonical_cash_checkout_test('00000000-0000-0000-0000-000000000001','00000000-0000-0000-0000-000000000011','00000000-0000-0000-0000-000000000031','00000000-0000-0000-0000-000000000940','00000000-0000-0000-0000-000000000942','[{"product_id":"00000000-0000-0000-0000-000000000041","quantity":1,"unit":"carton","revision":"2026-12-03T00:00:00Z"}]',2400,2400,'wholesale');
  raise exception 'EXPECTED_RECONCILIATION_FAILURE';
 exception when others then if sqlerrm<>'RW_CANONICAL_RECONCILIATION_FAILED' then raise;end if;end;
end $test$;
rollback;
-- A later valid sale consumes the remaining two pieces; replay of the old sale
-- must validate historic evidence without expecting the historic stock balance.
set role service_role;
do $test$ declare r jsonb;begin
 r:=public.rw_canonical_cash_checkout_test('00000000-0000-0000-0000-000000000001','00000000-0000-0000-0000-000000000011','00000000-0000-0000-0000-000000000031','00000000-0000-0000-0000-000000000941','00000000-0000-0000-0000-000000000944','[{"product_id":"00000000-0000-0000-0000-000000000041","quantity":2,"unit":"piece","revision":"2026-12-03T00:00:00Z"}]',1000,1000,'retail');
 if r->>'duplicate'<>'false' or (select quantity_on_hand from public.ingredients where id='00000000-0000-0000-0000-000000000051')<>0 then raise exception 'RW_EXACT_ZERO_FAILED';end if;
 r:=public.rw_canonical_cash_checkout_test('00000000-0000-0000-0000-000000000001','00000000-0000-0000-0000-000000000011','00000000-0000-0000-0000-000000000031','00000000-0000-0000-0000-000000000940','00000000-0000-0000-0000-000000000942','[{"product_id":"00000000-0000-0000-0000-000000000041","quantity":1,"unit":"carton","revision":"2026-12-03T00:00:00Z"}]',2400,2400,'wholesale');
 if r->>'duplicate'<>'true' or (select quantity_on_hand from public.ingredients where id='00000000-0000-0000-0000-000000000051')<>0 then raise exception 'RW_HISTORIC_REPLAY_FAILED';end if;
end $test$;
reset role;
select 'RW CANONICAL CONCURRENT STOCK / PAYMENT / REPLAY PASSED';
SQL
