#!/usr/bin/env bash
set -euo pipefail
# Only the isolated CI fixture. No production URLs or credentials.
P=(psql -X -v ON_ERROR_STOP=1)
ready(){ local app="$1"; for n in {1..50}; do
 if [[ "$("${P[@]}" -Atc "select count(*) from pg_stat_activity where application_name='$app' and wait_event='PgSleep'")" == 1 ]]; then return 0;fi
 sleep 0.1
 done; return 1; }
# Payment wins, a concurrent cancel must fail without consuming approval.
PGAPPNAME=optical_payment_first "${P[@]}" <<'SQL' &
begin;
set local role service_role;
select * from public.optical_complete_pos_payment_tx(public.fixture_id(10),public.fixture_id(11),public.fixture_id(75),public.fixture_id(1),'[{"method":"cash","amount":100}]','race-payment-first');
select pg_sleep(2);
commit;
SQL
pid=$!
trap 'kill "$pid" 2>/dev/null || true' EXIT
ready optical_payment_first
if "${P[@]}" -c "set role service_role; select * from public.optical_cancel_unpaid_pending_v1(public.fixture_id(10),public.fixture_id(11),public.fixture_id(60),public.fixture_id(75),public.fixture_id(1),public.fixture_id(175),'verified no tender',true)" >/tmp/optical-cancel-race.log 2>&1; then echo 'cancel won after committed payment';exit 1;fi
grep -q OPTICAL_CANCEL_ORDER_NOT_ELIGIBLE /tmp/optical-cancel-race.log
wait "$pid"
trap - EXIT
# Cancellation wins, a concurrent payment must fail with no stock deduction.
"${P[@]}" -c "insert into public.orders(id,tenant_id,branch_id,status,subtotal,total_amount,grand_total,shift_id) values(public.fixture_id(76),public.fixture_id(10),public.fixture_id(11),'queued',100,100,100,public.fixture_id(60)); insert into public.order_items values(public.fixture_id(76),public.fixture_id(10),public.fixture_id(11),public.fixture_id(30),1,100); insert into public.manager_pin_approvals values(public.fixture_id(176),public.fixture_id(10),public.fixture_id(11),'cancel_bill','orders',public.fixture_id(76),public.fixture_id(1),public.fixture_id(3),now()+interval '5 minutes',null);"
PGAPPNAME=optical_cancel_first "${P[@]}" <<'SQL' &
begin;
set local role service_role;
select * from public.optical_cancel_unpaid_pending_v1(public.fixture_id(10),public.fixture_id(11),public.fixture_id(60),public.fixture_id(76),public.fixture_id(1),public.fixture_id(176),'verified no tender',true);
select pg_sleep(2);
commit;
SQL
pid=$!
trap 'kill "$pid" 2>/dev/null || true' EXIT
ready optical_cancel_first
if "${P[@]}" >/tmp/optical-pay-race.log 2>&1 <<'SQL'
set role service_role;
select * from public.optical_complete_pos_payment_tx(public.fixture_id(10),public.fixture_id(11),public.fixture_id(76),public.fixture_id(1),'[{"method":"cash","amount":100}]','race-cancel-first');
SQL
then echo 'payment won after cancellation';exit 1;fi
grep -q OPTICAL_PAYMENT_ORDER_INVALID /tmp/optical-pay-race.log
wait "$pid"
trap - EXIT
"${P[@]}" <<'SQL'
do $$begin
 if not exists(select 1 from public.orders where id=public.fixture_id(75) and status='completed' and paid_total=100)
 or not exists(select 1 from public.orders where id=public.fixture_id(76) and status='cancelled' and paid_total=0)
 or (select count(*) from public.payments where order_id=public.fixture_id(75))<>1
 or exists(select 1 from public.payments where order_id=public.fixture_id(76))
 or (select count(*) from public.optical_pos_sale_stock_ledger where order_id=public.fixture_id(75))<>1
 or exists(select 1 from public.optical_pos_sale_stock_ledger where order_id=public.fixture_id(76))
 or (select on_hand from public.optical_stock_bins where id=public.fixture_id(40))<>7
 or not exists(select 1 from public.manager_pin_approvals where id=public.fixture_id(175) and consumed_at is null)
 or not exists(select 1 from public.manager_pin_approvals where id=public.fixture_id(176) and consumed_at is not null)
 then raise exception 'CONCURRENT_PAYMENT_CANCEL_INVARIANT_FAILED';end if;
end$$;
select 'PASS: concurrent checkout and cancel, both lock orderings' as result;
SQL
