\set ON_ERROR_STOP on
begin;
\ir ../rw-cash-vat-writer-fixture.sql
\ir ../../../supabase/migrations/20260825072057_pos_tax_invoice_registry_v1.sql
\ir ../rw-cash-credit-note-review-fixture.sql
do $test$
declare t uuid:='00000000-0000-0000-0000-000000000001';b uuid:='00000000-0000-0000-0000-000000000011';a uuid:='00000000-0000-0000-0000-000000000031';s uuid:='00000000-0000-0000-0000-000000000992';req uuid:='00000000-0000-0000-0000-0000000009ea';tax uuid:='00000000-0000-0000-0000-0000000009a1';rev text:='2026-12-04T06:00:00Z';lines jsonb:='[{"product_id":"00000000-0000-0000-0000-000000000041","unit":"carton","quantity":1,"revision":"2026-12-03T06:00:00Z"}]';x jsonb;v_order uuid;invoice uuid:='00000000-0000-0000-0000-0000000009eb';recipient uuid:='00000000-0000-0000-0000-0000000009ec';draft uuid:='00000000-0000-0000-0000-0000000009ed';
begin
 update public.tenant_tax_settings set is_enabled=true,settings='{"lines":[{"is_active":true,"label":"VAT","mode":"add_to_bill","rate_pct":7}]}',updated_at=rev::timestamptz where id=tax;
 perform public.rw_cash_register_intent_v1(t,b,a,s,req,lines,3371,3500,'wholesale',tax,rev);
 begin perform public.rw_checkout_cash_v1(t,b,a,s,req,lines,3150,3500,'wholesale',tax,rev);raise exception 'EXPECTED_FAILURE';exception when others then if sqlerrm<>'RW_LIVE_QUOTE_CONFLICT' then raise;end if;end;
 if (select quantity_on_hand from public.ingredients where id='00000000-0000-0000-0000-000000000051')<>6 or exists(select 1 from public.rw_checkout_quotes where request_id=req) then raise exception 'RW_VAT_ROLLBACK';end if;
 x:=public.rw_checkout_cash_v1(t,b,a,s,req,lines,3371,3500,'wholesale',tax,rev);v_order:=(x->>'orderId')::uuid;
 if not(x @> '{"paidMinor":3371,"changeMinor":129,"duplicate":false}') or not exists(select 1 from public.orders where id=v_order and subtotal=31.50 and tax_total=2.21 and grand_total=33.71 and paid_total=33.71 and status='completed') or (select count(*) from public.payments where order_id=v_order and amount=33.71)<>1 then raise exception 'RW_VAT_WRITER';end if;
 if public.rw_cash_reconcile_atomic_v1(t,b,a,s,req)->>'status'<>'snapshot_paid' then raise exception 'RW_VAT_RECONCILE';end if;
 update public.tenant_tax_settings set is_enabled=false,updated_at=clock_timestamp() where id=tax;
 if not(public.rw_checkout_cash_v1(t,b,a,s,req,lines,3371,3500,'wholesale',tax,rev) @> '{"duplicate":true}') then raise exception 'RW_VAT_HISTORICAL_REPLAY';end if;
 if (select quantity_on_hand from public.ingredients where id='00000000-0000-0000-0000-000000000051')<>0 then raise exception 'RW_VAT_STOCK';end if;
 if not(app.rw_fixture_fiscal_v1('[{"id":"a","gross":5},{"id":"b","gross":5}]',700,tax,rev) @> '{"vatMinor":1,"grandTotalMinor":11,"lines":[{"id":"a","vatMinor":1},{"id":"b","vatMinor":0}]}') then raise exception 'RW_VAT_ALLOCATION';end if;
 perform public.rw_cash_ack_paid_v1(t,b,a,s,req,v_order,3371,3500,129);
 perform public.rw_cash_request_reversal_v1(t,b,a,s,req,v_order,'Synthetic full VAT return review');
 begin perform public.rw_prepare_credit_note_fixture_v1(t,b,a,s,req,invoice,draft);raise exception 'EXPECTED_FAILURE';exception when others then if sqlerrm<>'RW_CREDIT_NOTE_INVOICE_REQUIRED' then raise;end if;end;
 insert into public.pos_tax_recipients(id,tenant_id,branch_id,entity_type,display_name,tax_id,address_line,subdistrict,district,province,postal_code) values(recipient,t,b,'company','Synthetic recipient','SYNTHETIC','Fixture only','Fixture','Fixture','Fixture','00000');
 insert into public.pos_tax_invoices(id,tenant_id,branch_id,recipient_id,order_id,invoice_no,subtotal_before_vat,vat_rate_pct,vat_amount,total_amount,recipient_snapshot,receipt_snapshot,issued_by) values(invoice,t,b,recipient,v_order,'SYNTHETIC-INV-ONLY',31.50,7,2.21,33.71,'{"name":"Synthetic recipient"}','{"source":"fixture"}',a);
 x:=public.rw_prepare_credit_note_fixture_v1(t,b,a,s,req,invoice,draft);
 if not(x @> '{"status":"credit_note_review_required","proposedNetReductionMinor":3150,"proposedVatReductionMinor":221,"proposedRefundMinor":3371,"issued":false,"refundRecorded":false,"duplicate":false}') then raise exception 'RW_CREDIT_NOTE_DRAFT';end if;
 if not(public.rw_prepare_credit_note_fixture_v1(t,b,a,s,req,invoice,draft) @> '{"duplicate":true}') then raise exception 'RW_CREDIT_NOTE_REPLAY';end if;
 if (select count(*) from public.rw_credit_note_review_fixture_v1 where request_id=req)<>1 or (select count(*) from public.payments where order_id=v_order and status='paid' and amount=33.71)<>1 or (select quantity_on_hand from public.ingredients where id='00000000-0000-0000-0000-000000000051')<>0 then raise exception 'RW_CREDIT_NOTE_SIDE_EFFECT';end if;
end $test$;
rollback;
select 'RW ACTUAL SIGNATURE VAT WRITER / HISTORICAL REPLAY / ATOMIC RECOVERY FIXTURE PASSED';
