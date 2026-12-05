#!/usr/bin/env bash
# Disposable CI only. Multiple database connections, not physical POS devices.
set -euo pipefail
test "${PGHOST:-}" = "127.0.0.1"
test "${PGDATABASE:-}" = "rw_warehouse_test"
PSQL=(psql -X -v ON_ERROR_STOP=1)
"${PSQL[@]}" <<'SQL'
begin;
do $$ begin if current_database()<>'rw_warehouse_test' then raise exception 'DISPOSABLE_DATABASE_REQUIRED';end if;end $$;
insert into public.shifts values('00000000-0000-0000-0000-000000000980','00000000-0000-0000-0000-000000000001','00000000-0000-0000-0000-000000000011','open');
update public.products set price=5,metadata='{"rw_carton_pieces":6,"rw_wholesale_price":4,"rw_wholesale_min_pieces":6}',updated_at='2026-12-03T04:00:00Z' where id='00000000-0000-0000-0000-000000000041';
update public.ingredients set quantity_on_hand=12,avg_unit_cost=2 where id='00000000-0000-0000-0000-000000000051';
insert into public.rw_canonical_test_fiscal_policy values('00000000-0000-0000-0000-000000000981','00000000-0000-0000-0000-000000000001',null,1,'inclusive',700,2000);
insert into public.rw_canonical_test_transfer_evidence values('00000000-0000-0000-0000-000000000982','00000000-0000-0000-0000-000000000001','00000000-0000-0000-0000-000000000011','00000000-0000-0000-0000-000000000983',1000,'synthetic-document-race-983','verified',now()+interval '1 hour');
do $setup$ declare r jsonb; t uuid:='00000000-0000-0000-0000-000000000001';b uuid:='00000000-0000-0000-0000-000000000011';a uuid:='00000000-0000-0000-0000-000000000031';
begin
 r:=public.rw_canonical_tender_checkout_test(t,b,a,'00000000-0000-0000-0000-000000000980','00000000-0000-0000-0000-000000000983',
 '[{"product_id":"00000000-0000-0000-0000-000000000041","quantity":1,"unit":"carton","revision":"2026-12-03T04:00:00Z"}]',2160,
 '{"cash_minor":1160,"transfer_minor":1000,"cash_received_minor":2000,"evidence_id":"00000000-0000-0000-0000-000000000982"}','wholesale',
 '{"policy_id":"00000000-0000-0000-0000-000000000981","revision":1,"bill_discount":{"kind":"percent","bps":1000},"line_discounts":{}}');
 if not(r @> '{"paid_minor":2160,"change_minor":840,"duplicate":false}') then raise exception 'RW_REGRESSION_SETUP_FAILED';end if;
 insert into public.rw_test_document_identity values(t,b,(r->>'order_id')::uuid,'{"display_name":"Fixture Shop","branch_name":"Fixture Branch","operator":"Fixture Seller","tax_id":"1000000000019","branch_no":"00000","address":"Fixture address"}',
 '{"display_name":"Fixture Buyer","tax_id":"1000000000019","branch_no":"00000","address":"Fixture buyer address"}',
 '[{"id":"00000000-0000-0000-0000-000000000041","name":"Fixture carton"}]',true);
end $setup$;
commit;
SQL
first=""; retry=""; conflict=""
cleanup(){ for pid in "$first" "$retry" "$conflict"; do if [[ -n "$pid" ]]; then kill "$pid" 2>/dev/null || true; fi; done; }
trap cleanup EXIT
PGAPPNAME=rw_doc_first "${PSQL[@]}" <<'SQL' &
begin;
set local role service_role;
do $test$ declare r jsonb;oid uuid;begin
 select id into strict oid from public.orders where request_id='rw-test:00000000-0000-0000-0000-000000000983';
 r:=public.rw_issue_tax_document_test('00000000-0000-0000-0000-000000000001','00000000-0000-0000-0000-000000000011','00000000-0000-0000-0000-000000000031',oid,'full');
 if r->>'duplicate'<>'false' then raise exception 'RW_DOC_FIRST_NOT_NEW';end if;
end $test$;
select pg_sleep(8);
commit;
SQL
first=$!
ready=0
for attempt in {1..50}; do
 if [[ "$("${PSQL[@]}" -Atc "select count(*) from pg_stat_activity where application_name='rw_doc_first' and wait_event='PgSleep'")" = 1 ]]; then ready=1; break; fi
 sleep 0.1
done
test "$ready" = 1
PGAPPNAME=rw_doc_retry "${PSQL[@]}" <<'SQL' &
set role service_role;
do $test$ declare r jsonb;oid uuid;begin
 select id into strict oid from public.orders where request_id='rw-test:00000000-0000-0000-0000-000000000983';
 r:=public.rw_issue_tax_document_test('00000000-0000-0000-0000-000000000001','00000000-0000-0000-0000-000000000011','00000000-0000-0000-0000-000000000031',oid,'full');
 if r->>'duplicate'<>'true' or (r->>'invoiceId')::uuid is distinct from (select id from public.pos_tax_invoices where order_id=oid) then raise exception 'RW_DOC_RETRY_NOT_IDEMPOTENT';end if;
end $test$;
SQL
retry=$!
PGAPPNAME=rw_doc_conflict "${PSQL[@]}" <<'SQL' &
set role service_role;
do $test$ declare oid uuid;begin
 select id into strict oid from public.orders where request_id='rw-test:00000000-0000-0000-0000-000000000983';
 begin
 perform public.rw_issue_tax_document_test('00000000-0000-0000-0000-000000000001','00000000-0000-0000-0000-000000000011','00000000-0000-0000-0000-000000000031',oid,'abbreviated');
 raise exception 'EXPECTED_DOCUMENT_CONFLICT';
 exception when others then if sqlerrm<>'RW_TAX_DOCUMENT_CONFLICT' then raise;end if;end;
end $test$;
SQL
conflict=$!
blocked=0
for attempt in {1..50}; do
 if [[ "$("${PSQL[@]}" -Atc "select count(*) from pg_stat_activity s where s.application_name in ('rw_doc_retry','rw_doc_conflict') and s.wait_event_type='Lock' and cardinality(pg_blocking_pids(s.pid))>0")" = 2 ]]; then blocked=1; break; fi
 sleep 0.1
done
test "$blocked" = 1
wait "$first"; first=""
wait "$retry"; retry=""
wait "$conflict"; conflict=""
trap - EXIT
"${PSQL[@]}" <<'SQL'
do $test$ declare oid uuid; s jsonb;begin
 select id into strict oid from public.orders where request_id='rw-test:00000000-0000-0000-0000-000000000983';
 select receipt_snapshot into strict s from public.pos_tax_invoices where order_id=oid;
 if not(s @> '{"priceMode":"wholesale","paidMinor":2160,"fiscal":{"subtotalMinor":2400,"discountMinor":240,"taxableBaseMinor":2019,"vatMinor":141,"grandTotalMinor":2160},"tender":{"cashReceivedMinor":2000,"changeMinor":840}}')
 or s->'items'->0 ? 'sku'
 or (select count(*) from public.pos_tax_invoices where order_id=oid and status='issued' and subtotal_before_vat=20.19 and vat_amount=1.41 and total_amount=21.60 and metadata->>'rw_test_kind'='full')<>1
 or (select count(*) from public.payments where order_id=oid)<>2
 or (select count(*) from public.payments where order_id=oid and method='cash' and amount=11.60 and status='paid')<>1
 or (select count(*) from public.payments where order_id=oid and method='bank_transfer' and amount=10 and status='paid')<>1
 or (select count(*) from public.rw_canonical_test_transfer_uses where order_id=oid)<>1
 or (select count(*) from public.stock_movements where ref_table='orders' and ref_id=oid and movement_type='sale_deduction' and quantity_delta=-6)<>1
 or (select quantity_on_hand from public.ingredients where id='00000000-0000-0000-0000-000000000051')<>6
 then raise exception 'RW_DOCUMENT_RACE_RECONCILIATION_FAILED';end if;
end $test$;
select 'RW CONCURRENT TAX DOCUMENT / WHOLESALE SPLIT RECONCILIATION PASSED';
SQL
