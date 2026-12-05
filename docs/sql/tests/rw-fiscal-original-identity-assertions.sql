-- Synthetic negative and positive identity tests; caller must already have
-- installed A1 and fiscal draft in an outer transaction.
do $guard$ begin
 if current_database()<>'rw_warehouse_test'
 or (select shobj_description(oid,'pg_database') from pg_database where datname=current_database()) is distinct from 'CPI_RW_SYNTHETIC_CATALOG_PROJECTION'
 then raise exception 'RW_DISPOSABLE_FIXTURE_REQUIRED';end if;
end $guard$;
savepoint rw_fiscal_identity_test;
-- Remove empty fences ONLY inside this disposable savepoint, after ACL checks.
alter table public.rw_checkout_release drop constraint rw_checkout_install_empty_fence;
alter table public.rw_native_vat_evidence_candidate_v1 drop constraint rw_native_vat_evidence_empty_fence;
alter table public.rw_fiscal_issuance_candidate_v1 drop constraint rw_fiscal_issuance_candidate_empty_fence;
do $test$
declare t uuid:='00000000-0000-0000-0000-000000000001'; b uuid:='00000000-0000-0000-0000-000000000011';
 t2 uuid:='00000000-0000-0000-0000-000000000002'; b2 uuid:='00000000-0000-0000-0000-000000000012';
 a uuid:='00000000-0000-0000-0000-000000000031'; approver uuid:='00000000-0000-0000-0000-000000000032';
 req uuid:=gen_random_uuid(); ord uuid:=gen_random_uuid(); ord2 uuid:=gen_random_uuid(); inv uuid:=gen_random_uuid();
 bad_scope uuid:=gen_random_uuid(); bad_order uuid:=gen_random_uuid(); r uuid:=gen_random_uuid(); r2 uuid:=gen_random_uuid();
 key uuid:=gen_random_uuid(); cn uuid:=gen_random_uuid(); refund uuid:=gen_random_uuid(); h text:=repeat('a',64);
begin
 insert into public.rw_checkout_release(tenant_id,branch_id,approval_ref,approved_by) values(t,b,'SYNTHETIC-IDENTITY-ONLY',a);
 insert into public.orders(id,tenant_id,branch_id,shift_id,order_no,order_type,subtotal,discount_amount,gp_amount,tax_total,total_amount,grand_total,status,created_by)
 values(ord,t,b,gen_random_uuid(),'FIXTURE-IDENTITY','takeaway',100,0,0,7,107,107,'completed',a),
 (ord2,t,b,gen_random_uuid(),'FIXTURE-OTHER','takeaway',100,0,0,7,107,107,'completed',a);
 insert into public.rw_checkout_quotes(tenant_id,branch_id,request_id,order_id,actor_id,session_id,device_id,shift_id,release_revision,price_mode,request_hash,payload,vat_mode,rate_bps,policy_id,policy_revision,gross_minor,discount_minor,net_minor,vat_minor,payable_minor,fiscal_snapshot)
 values(t,b,req,ord,a,gen_random_uuid(),gen_random_uuid(),gen_random_uuid(),1,'retail',h,'[{}]','exclusive',700,gen_random_uuid(),'fixture',10000,0,10000,700,10700,'{}');
 insert into public.pos_tax_recipients(id,tenant_id,branch_id,entity_type,display_name,tax_id,address_line,subdistrict,district,province,postal_code)
 values(r,t,b,'company','Synthetic recipient','SYNTHETIC','Fixture','Fixture','Fixture','Fixture','00000'),
 (r2,t2,b2,'company','Synthetic other','SYNTHETIC','Fixture','Fixture','Fixture','Fixture','00000');
 insert into public.pos_tax_invoices(id,tenant_id,branch_id,recipient_id,order_id,invoice_no,subtotal_before_vat,vat_rate_pct,vat_amount,total_amount)
 values(inv,t,b,r,ord,'FIXTURE-INV',100,7,7,107),(bad_scope,t2,b2,r2,ord,'FIXTURE-OTHER-SCOPE',100,7,7,107),
 (bad_order,t,b,r,ord2,'FIXTURE-OTHER-ORDER',100,7,7,107);
 -- Different branch/tenant and wrong order must be rejected despite a real invoice ID.
 foreach bad_scope in array array[bad_scope,bad_order] loop
  begin
   insert into public.rw_native_vat_evidence_candidate_v1(tenant_id,branch_id,request_id,finance_request_key,invoice_id,event_kind,order_id,request_hash,net_minor,vat_minor,total_minor,actor_id,accountant_id)
   values(t,b,req,key,bad_scope,'sale',ord,h,10000,700,10700,a,approver);
   raise exception 'EXPECTED_FAILURE';
  exception when others then if sqlerrm<>'RW_FISCAL_INVOICE_SCOPE' then raise;end if;end;
  begin
   insert into public.rw_fiscal_issuance_candidate_v1 values(t,b,req,cn,bad_scope,refund,'credit_note','FIXTURE-CN',10000,700,10000,700,'{}',h,now(),a,approver);
   raise exception 'EXPECTED_FAILURE';
  exception when others then if sqlerrm<>'RW_FISCAL_INVOICE_SCOPE' then raise;end if;end;
 end loop;
 begin
  insert into public.rw_native_vat_evidence_candidate_v1(tenant_id,branch_id,request_id,finance_request_key,invoice_id,event_kind,order_id,request_hash,net_minor,vat_minor,total_minor,actor_id,accountant_id)
  values(t,b,req,key,inv,'sale',ord,repeat('b',64),10000,700,10700,a,approver);
  raise exception 'EXPECTED_FAILURE';
 exception when others then if sqlerrm<>'RW_FISCAL_ORDER_IDENTITY' then raise;end if;end;
 begin
  insert into public.rw_fiscal_issuance_candidate_v1 values(t,b,req,cn,inv,refund,'credit_note','FIXTURE-CN',9900,700,9900,700,'{}',h,now(),a,approver);
  raise exception 'EXPECTED_FAILURE';
 exception when others then if sqlerrm<>'RW_FISCAL_INVOICE_AMOUNT' then raise;end if;end;
 update public.pos_tax_invoices set status='voided' where id=inv;
 begin
  insert into public.rw_fiscal_issuance_candidate_v1 values(t,b,req,cn,inv,refund,'credit_note','FIXTURE-CN',10000,700,10000,700,'{}',h,now(),a,approver);
  raise exception 'EXPECTED_FAILURE';
 exception when others then if sqlerrm<>'RW_FISCAL_INVOICE_SCOPE' then raise;end if;end;
 update public.pos_tax_invoices set status='issued' where id=inv;
 insert into public.rw_native_vat_evidence_candidate_v1(tenant_id,branch_id,request_id,finance_request_key,invoice_id,event_kind,order_id,request_hash,net_minor,vat_minor,total_minor,actor_id,accountant_id)
 values(t,b,req,key,inv,'sale',ord,h,10000,700,10700,a,approver);
 insert into public.rw_fiscal_issuance_candidate_v1 values(t,b,req,cn,inv,refund,'credit_note','FIXTURE-CN',10000,700,10000,700,'{}',h,now(),a,approver);
 raise notice 'RW_FISCAL_EXACT_SCOPE_ORDER_AMOUNT_STATUS_PASSED';
end $test$;
rollback to savepoint rw_fiscal_identity_test;
do $verify$ begin
 if exists(select 1 from public.rw_native_vat_evidence_candidate_v1) or exists(select 1 from public.rw_fiscal_issuance_candidate_v1) or exists(select 1 from public.rw_checkout_release) then raise exception 'RW_FISCAL_TEST_ROWS_REMAIN';end if;
 if (select count(*) from pg_constraint where conname in ('rw_checkout_install_empty_fence','rw_native_vat_evidence_empty_fence','rw_fiscal_issuance_candidate_empty_fence') and convalidated and pg_get_expr(conbin,conrelid)='false')<>3 then raise exception 'RW_FISCAL_TEST_FENCE_RESTORE';end if;
end $verify$;
