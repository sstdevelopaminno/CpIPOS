\set ON_ERROR_STOP on
begin;
do $$ begin if current_database()<>'rw_warehouse_test' then raise exception 'DISPOSABLE_DATABASE_REQUIRED';end if;end $$;
insert into public.shifts values('00000000-0000-0000-0000-000000000970','00000000-0000-0000-0000-000000000001','00000000-0000-0000-0000-000000000011','open');
update public.products set price=5,metadata='{"rw_carton_pieces":6}',updated_at='2026-12-03T03:00:00Z' where id='00000000-0000-0000-0000-000000000041';
update public.ingredients set quantity_on_hand=20,avg_unit_cost=2 where id='00000000-0000-0000-0000-000000000051';
insert into public.rw_canonical_test_fiscal_policy values('00000000-0000-0000-0000-000000000971','00000000-0000-0000-0000-000000000001',null,1,'inclusive',700,2000);
do $setup$ declare r jsonb; i int; t uuid:='00000000-0000-0000-0000-000000000001';b uuid:='00000000-0000-0000-0000-000000000011';a uuid:='00000000-0000-0000-0000-000000000031';sh uuid:='00000000-0000-0000-0000-000000000970';
begin
 for i in 972..974 loop
 r:=public.rw_canonical_cash_checkout_test(t,b,a,sh,('00000000-0000-0000-0000-'||lpad(i::text,12,'0'))::uuid,
 '[{"product_id":"00000000-0000-0000-0000-000000000041","quantity":1,"unit":"carton","revision":"2026-12-03T03:00:00Z"}]',2700,2700,'retail','{"policy_id":"00000000-0000-0000-0000-000000000971","revision":1,"bill_discount":{"kind":"percent","bps":1000},"line_discounts":{}}');
 insert into public.rw_test_document_identity values(t,b,(r->>'order_id')::uuid,'{"display_name":"Fixture Shop","branch_name":"Fixture Branch","operator":"Fixture Seller","tax_id":"1000000000019","branch_no":"00000","address":"Fixture address"}',
 case when i=973 then null else '{"display_name":"Fixture Buyer","tax_id":"1000000000019","branch_no":"00000","address":"Fixture buyer address"}'::jsonb end,
 '[{"id":"00000000-0000-0000-0000-000000000041","name":"Fixture carton","sku":"A"}]',i<>974);
 end loop;
end $setup$;
set local role service_role;
do $test$ declare t uuid:='00000000-0000-0000-0000-000000000001';b uuid:='00000000-0000-0000-0000-000000000011';a uuid:='00000000-0000-0000-0000-000000000031';o1 uuid;o2 uuid;o3 uuid;s jsonb;r jsonb;r2 jsonb;
begin
 select id into strict o1 from public.orders where request_id='rw-test:00000000-0000-0000-0000-000000000972';
 select id into strict o2 from public.orders where request_id='rw-test:00000000-0000-0000-0000-000000000973';
 select id into strict o3 from public.orders where request_id='rw-test:00000000-0000-0000-0000-000000000974';
 if has_function_privilege('authenticated','public.rw_issue_tax_document_test(uuid,uuid,uuid,uuid,text)','EXECUTE') or has_table_privilege('service_role','public.rw_test_document_identity','INSERT') then raise exception 'RW_DOCUMENT_PERMISSION_FAILED';end if;
 if public.rw_test_tax_id_valid('1000000000019') is distinct from true or public.rw_test_tax_id_valid('1000000000017') is distinct from false
 or public.rw_test_tax_id_valid('not-a-tax-id') is distinct from false then raise exception 'RW_TAX_CHECKSUM_REGRESSION';end if;
 begin perform public.rw_document_snapshot_test(t,b,'00000000-0000-0000-0000-000000000032',o1);raise exception 'EXPECTED_FAILURE';
 exception when others then if sqlerrm<>'FORBIDDEN_PROCUREMENT' then raise;end if;end;
 begin perform public.rw_document_snapshot_test(t,b,a,'00000000-0000-0000-0000-000000000999');raise exception 'EXPECTED_FAILURE';
 exception when others then if sqlerrm<>'RW_DOCUMENT_UNPAID_OR_NOT_FOUND' then raise;end if;end;
 s:=public.rw_document_snapshot_test(t,b,a,o1);
 if not(s @> '{"paidMinor":2700,"fiscal":{"vatMinor":177,"taxableBaseMinor":2523},"items":[{"unit":"carton","quantity":1,"piecesPerUnit":6,"baseQuantity":6,"unitMinor":500}]}') then raise exception 'RW_DOCUMENT_SNAPSHOT_FAILED';end if;
 begin
  update public.orders set metadata=jsonb_set(metadata,'{rw_tender_snapshot,changeMinor}','1') where id=o1;
  perform public.rw_document_snapshot_test(t,b,a,o1);raise exception 'EXPECTED_FAILURE';
 exception when others then if sqlerrm<>'RW_DOCUMENT_RECONCILIATION_FAILED' then raise;end if;end;
 r:=public.rw_issue_tax_document_test(t,b,a,o1,'full');r2:=public.rw_issue_tax_document_test(t,b,a,o1,'full');
 if r->>'invoiceId' is distinct from r2->>'invoiceId' or r2->>'duplicate'<>'true' then raise exception 'RW_DOCUMENT_REPLAY_FAILED';end if;
 begin perform public.rw_issue_tax_document_test(t,b,a,o1,'abbreviated');raise exception 'EXPECTED_FAILURE';exception when others then if sqlerrm<>'RW_TAX_DOCUMENT_CONFLICT' then raise;end if;end;
 begin perform public.rw_issue_tax_document_test(t,b,a,o2,'full');raise exception 'EXPECTED_FAILURE';exception when others then if sqlerrm<>'RW_BUYER_IDENTITY_INVALID' then raise;end if;end;
 perform public.rw_issue_tax_document_test(t,b,a,o2,'abbreviated');
 begin perform public.rw_issue_tax_document_test(t,b,a,o3,'full');raise exception 'EXPECTED_FAILURE';exception when others then if sqlerrm<>'RW_VAT_REGISTRATION_REQUIRED' then raise;end if;end;
 if (select count(*) from public.pos_tax_invoices where tenant_id=t and branch_id=b and order_id in(o1,o2,o3))<>2
 or (select count(*) from public.pos_tax_invoices where order_id=o1 and subtotal_before_vat=25.23 and vat_amount=1.77 and total_amount=27)<>1
 or (select count(*) from public.payments where order_id in(o1,o2,o3))<>3
 or (select quantity_on_hand from public.ingredients where id='00000000-0000-0000-0000-000000000051')<>2 then raise exception 'RW_DOCUMENT_FINANCIAL_SIDE_EFFECT';end if;
end $test$;
rollback;
select 'RW DOCUMENT SNAPSHOT / TAX REGISTER PASSED';
