\set ON_ERROR_STOP on
begin;
do $$ begin if current_database()<>'rw_warehouse_test' then raise exception 'DISPOSABLE_DATABASE_REQUIRED';end if;end $$;
insert into public.shifts values('00000000-0000-0000-0000-000000000960','00000000-0000-0000-0000-000000000001','00000000-0000-0000-0000-000000000011','open');
update public.products set price=5,metadata='{}',updated_at='2026-12-03T02:00:00Z' where id='00000000-0000-0000-0000-000000000041';
update public.ingredients set quantity_on_hand=20,avg_unit_cost=2 where id='00000000-0000-0000-0000-000000000051';
insert into public.rw_canonical_test_fiscal_policy values('00000000-0000-0000-0000-000000000968','00000000-0000-0000-0000-000000000001',null,1,'exclusive',700,0);
insert into public.rw_canonical_test_transfer_evidence values
('00000000-0000-0000-0000-000000000961','00000000-0000-0000-0000-000000000001','00000000-0000-0000-0000-000000000011','00000000-0000-0000-0000-000000000964',1100,'synthetic-split-964','verified',now()+interval '1 hour'),
('00000000-0000-0000-0000-000000000962','00000000-0000-0000-0000-000000000001','00000000-0000-0000-0000-000000000011','00000000-0000-0000-0000-000000000965',1605,'synthetic-transfer-965','verified',now()+interval '1 hour'),
('00000000-0000-0000-0000-000000000963','00000000-0000-0000-0000-000000000001','00000000-0000-0000-0000-000000000011','00000000-0000-0000-0000-000000000964',1100,'synthetic-failed-964','failed',now()+interval '1 hour');
set local role service_role;
do $test$ declare t uuid:='00000000-0000-0000-0000-000000000001';b uuid:='00000000-0000-0000-0000-000000000011';a uuid:='00000000-0000-0000-0000-000000000031';sh uuid:='00000000-0000-0000-0000-000000000960';
 req uuid:='00000000-0000-0000-0000-000000000964';oid uuid;r jsonb;
 lines jsonb:='[{"product_id":"00000000-0000-0000-0000-000000000041","quantity":3,"unit":"piece","revision":"2026-12-03T02:00:00Z"}]';
 policy jsonb:='{"policy_id":"00000000-0000-0000-0000-000000000968","revision":1,"bill_discount":null,"line_discounts":{}}';
 tender jsonb:='{"cash_minor":505,"transfer_minor":1100,"cash_received_minor":1000,"evidence_id":"00000000-0000-0000-0000-000000000961"}';
begin
 if has_function_privilege('authenticated','public.rw_canonical_tender_checkout_test(uuid,uuid,uuid,uuid,uuid,jsonb,bigint,jsonb,text,jsonb)','EXECUTE')
 or has_table_privilege('service_role','public.rw_canonical_test_transfer_evidence','INSERT') then raise exception 'RW_UNTRUSTED_EVIDENCE_WRITER';end if;
 begin perform public.rw_canonical_tender_checkout_test(t,b,a,sh,req,lines,1605,jsonb_set(tender,'{cash_minor}','504'),'retail',policy);raise exception 'EXPECTED_FAILURE';
 exception when others then if sqlerrm<>'RW_PAYMENT_TOTAL_MISMATCH' then raise;end if;end;
 begin perform public.rw_canonical_tender_checkout_test(t,b,a,sh,req,lines,1605,jsonb_set(tender,'{cash_received_minor}','504'),'retail',policy);raise exception 'EXPECTED_FAILURE';
 exception when others then if sqlerrm<>'RW_CASH_INSUFFICIENT' then raise;end if;end;
 begin perform public.rw_canonical_tender_checkout_test(t,b,a,sh,req,lines,1605,jsonb_set(tender,'{evidence_id}','null'),'retail',policy);raise exception 'EXPECTED_FAILURE';
 exception when others then if sqlerrm<>'RW_TRANSFER_EVIDENCE_REQUIRED' then raise;end if;end;
 begin perform public.rw_canonical_tender_checkout_test(t,b,a,sh,req,lines,1605,jsonb_set(tender,'{evidence_id}','"00000000-0000-0000-0000-000000000963"'),'retail',policy);raise exception 'EXPECTED_FAILURE';
 exception when others then if sqlerrm<>'RW_TRANSFER_EVIDENCE_INVALID' then raise;end if;end;
 if exists(select 1 from public.orders where request_id='rw-test:'||req::text) or exists(select 1 from public.rw_canonical_test_quotes where request_key='rw-test:'||req::text)
 or exists(select 1 from public.rw_canonical_test_transfer_uses where request_key='rw-payment:'||req::text)
 or (select quantity_on_hand from public.ingredients where id='00000000-0000-0000-0000-000000000051')<>20 then raise exception 'RW_TENDER_ROLLBACK_FAILED';end if;
 r:=public.rw_canonical_tender_checkout_test(t,b,a,sh,req,lines,1605,tender,'retail',policy);oid:=(r->>'order_id')::uuid;
 if not(r @> '{"paid_minor":1605,"cash_received_minor":1000,"change_minor":495,"duplicate":false}') or
 (select count(*) from public.payments where order_id=oid and method='cash' and amount=5.05)<>1 or
 (select count(*) from public.payments where order_id=oid and method='bank_transfer' and amount=11 and reference_no='synthetic-split-964')<>1 then raise exception 'RW_SPLIT_FAILED';end if;
 if public.rw_canonical_tender_checkout_test(t,b,a,sh,req,lines,1605,tender,'retail',policy)->>'duplicate'<>'true' then raise exception 'RW_SPLIT_REPLAY_FAILED';end if;
 begin perform public.rw_canonical_tender_checkout_test(t,b,a,sh,req,lines,1605,jsonb_set(tender,'{cash_received_minor}','1100'),'retail',policy);raise exception 'EXPECTED_FAILURE';
 exception when others then if sqlerrm<>'REQUEST_CONFLICT' then raise;end if;end;
 begin perform public.rw_canonical_tender_checkout_test(t,b,a,sh,'00000000-0000-0000-0000-000000000966',lines,1605,tender,'retail',policy);raise exception 'EXPECTED_FAILURE';
 exception when others then if sqlerrm<>'RW_TRANSFER_EVIDENCE_INVALID' then raise;end if;end;
 r:=public.rw_canonical_tender_checkout_test(t,b,a,sh,'00000000-0000-0000-0000-000000000965',lines,1605,'{"cash_minor":0,"transfer_minor":1605,"cash_received_minor":0,"evidence_id":"00000000-0000-0000-0000-000000000962"}','retail',policy);
 if not(r @> '{"paid_minor":1605,"cash_received_minor":0,"change_minor":0,"duplicate":false}') then raise exception 'RW_TRANSFER_FAILED';end if;
 r:=public.rw_canonical_tender_checkout_test(t,b,a,sh,'00000000-0000-0000-0000-000000000967',lines,1605,'{"cash_minor":1605,"transfer_minor":0,"cash_received_minor":2000,"evidence_id":null}','retail',policy);
 if not(r @> '{"paid_minor":1605,"cash_received_minor":2000,"change_minor":395,"duplicate":false}') or
 (select quantity_on_hand from public.ingredients where id='00000000-0000-0000-0000-000000000051')<>11
 or (select count(*) from public.rw_canonical_test_transfer_uses where tenant_id=t and branch_id=b)<>2 then raise exception 'RW_CASH_OR_STOCK_FAILED';end if;
end $test$;
rollback;
select 'RW CANONICAL TENDER / EVIDENCE / SPLIT PASSED';
