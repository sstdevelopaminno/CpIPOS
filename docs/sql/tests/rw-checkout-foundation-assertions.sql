\set ON_ERROR_STOP on
begin;
do $$ begin if current_database()<>'rw_warehouse_test' then raise exception 'DISPOSABLE_DATABASE_REQUIRED';end if;end $$;
\ir ../rw-checkout-foundation-candidate.sql
-- Postflight before any synthetic rows exist.
do $test$ declare n text; c oid; role_name text; action text; rows_found bigint;
begin
 foreach n in array array['rw_checkout_release','rw_checkout_quotes','rw_checkout_quote_lines','rw_checkout_tenders','rw_checkout_transfer_uses','rw_checkout_document_identity'] loop
 select oid into strict c from pg_class where oid=to_regclass('public.'||n) and relrowsecurity;
 execute format('select count(*) from public.%I',n) into rows_found;
 if rows_found<>0 or not has_table_privilege('service_role',c,'select') then raise exception 'RW_FOUNDATION_POSTFLIGHT_FAILED:%',n;end if;
 foreach role_name in array array['anon','authenticated','service_role'] loop
 foreach action in array array['INSERT','UPDATE','DELETE','TRUNCATE','REFERENCES','TRIGGER'] loop
 if has_table_privilege(role_name,c,action) then raise exception 'RW_FOUNDATION_WRITE_GRANT:%:%:%',n,role_name,action;end if;
 end loop;
 if has_any_column_privilege(role_name,c,'insert') or has_any_column_privilege(role_name,c,'update') or has_any_column_privilege(role_name,c,'references') then raise exception 'RW_FOUNDATION_COLUMN_WRITE_GRANT';end if;
 if role_name<>'service_role' and (has_table_privilege(role_name,c,'select') or has_any_column_privilege(role_name,c,'select')) then raise exception 'RW_FOUNDATION_BROWSER_READ';end if;
 end loop;
 end loop;
end $test$;
-- Existing registry row is fixture-only and rolled back. Two scoped rows permit
-- negative composite-FK and provider-replay tests without touching live data.
insert into public.rw_live_branch_release(tenant_id,branch_id,stage,approved_by,approval_ref) values
('00000000-0000-0000-0000-000000000001','00000000-0000-0000-0000-000000000011','readiness','00000000-0000-0000-0000-000000000031','SYNTHETIC foundation'),
('00000000-0000-0000-0000-000000000002','00000000-0000-0000-0000-000000000012','readiness','00000000-0000-0000-0000-000000000031','SYNTHETIC foundation') on conflict(tenant_id,branch_id) do nothing;
insert into public.rw_checkout_release(tenant_id,branch_id,approval_ref,approved_by)
select tenant_id,branch_id,'SYNTHETIC foundation','00000000-0000-0000-0000-000000000031' from public.rw_live_branch_release where branch_id in ('00000000-0000-0000-0000-000000000011','00000000-0000-0000-0000-000000000012');
do $test$ declare t uuid:='00000000-0000-0000-0000-000000000001';b uuid:='00000000-0000-0000-0000-000000000011';r uuid:='00000000-0000-0000-0000-000000000995';q public.rw_checkout_quotes%rowtype;
begin
 begin update public.rw_checkout_release set checkout_enabled=true where tenant_id=t and branch_id=b;raise exception 'EXPECTED_FAILURE';exception when check_violation then null;end;
 insert into public.rw_checkout_quotes(tenant_id,branch_id,request_id,order_id,actor_id,session_id,device_id,shift_id,release_revision,price_mode,request_hash,payload,vat_mode,rate_bps,policy_id,policy_revision,gross_minor,discount_minor,net_minor,vat_minor,payable_minor,fiscal_snapshot)
 values(t,b,r,'00000000-0000-0000-0000-000000000996','00000000-0000-0000-0000-000000000031',r,r,r,1,'wholesale',repeat('a',64),'[{}]','inclusive',700,r,'fixture-1',2400,240,2019,141,2160,'{}');
 insert into public.rw_checkout_quote_lines values(t,b,r,r,r,now(),'carton',1,6,6,400,2400,0,240,2019,141,2160,1200);
 insert into public.rw_checkout_tenders values(t,b,r,'fixture-payment',repeat('b',64),1160,1000,2000,840,'{}');
 insert into public.rw_checkout_transfer_uses values(t,b,r,r,repeat('c',64),1000,now(),now()+interval '1 hour');
 insert into public.rw_checkout_document_identity(tenant_id,branch_id,request_id,seller_snapshot,buyer_snapshot,item_snapshot,identity_hash) values(t,b,r,'{"name":"fixture"}',null,'[{}]',repeat('d',64));
 begin update public.rw_checkout_quotes set vat_minor=142 where tenant_id=t and branch_id=b and request_id=r;raise exception 'EXPECTED_FAILURE';exception when check_violation then null;end;
 begin update public.rw_checkout_quote_lines set base_quantity=5 where tenant_id=t and branch_id=b and request_id=r;raise exception 'EXPECTED_FAILURE';exception when check_violation then null;end;
 begin update public.rw_checkout_tenders set change_minor=841 where tenant_id=t and branch_id=b and request_id=r;raise exception 'EXPECTED_FAILURE';exception when check_violation then null;end;
 begin insert into public.rw_checkout_document_identity(tenant_id,branch_id,request_id,seller_snapshot,item_snapshot,identity_hash) values('00000000-0000-0000-0000-000000000002','00000000-0000-0000-0000-000000000012',r,'{}','[{}]',repeat('e',64));raise exception 'EXPECTED_FAILURE';exception when foreign_key_violation then null;end;
 begin insert into public.rw_checkout_quotes select * from public.rw_checkout_quotes where tenant_id=t and branch_id=b and request_id=r;raise exception 'EXPECTED_FAILURE';exception when unique_violation then null;end;
 select * into strict q from public.rw_checkout_quotes where tenant_id=t and branch_id=b and request_id=r;
 q.request_id:='00000000-0000-0000-0000-000000000997';
 begin insert into public.rw_checkout_quotes select (q).*;raise exception 'EXPECTED_FAILURE';exception when unique_violation then null;end;
 q.order_id:='00000000-0000-0000-0000-000000000998'; insert into public.rw_checkout_quotes select (q).*;
 insert into public.rw_checkout_tenders values(t,b,q.request_id,'fixture-payment-2',repeat('e',64),1160,1000,2000,840,'{}');
 begin insert into public.rw_checkout_transfer_uses values(t,b,q.request_id,'00000000-0000-0000-0000-000000000998',repeat('c',64),1000,now(),now()+interval '1 hour');raise exception 'EXPECTED_FAILURE';exception when unique_violation then null;end;
 -- Explicit retention review hold: registry/history cannot be silently removed.
 begin delete from public.rw_checkout_release where tenant_id=t and branch_id=b;raise exception 'EXPECTED_FAILURE';exception when foreign_key_violation then null;end;
end $test$;
set local role service_role;
do $test$ begin
 if (select count(*) from public.rw_checkout_quotes)<>2 then raise exception 'RW_FOUNDATION_SERVICE_READ_FAILED';end if;
 begin update public.rw_checkout_quotes set fiscal_snapshot='{}';raise exception 'EXPECTED_FAILURE';exception when insufficient_privilege then null;end;
 begin delete from public.rw_checkout_transfer_uses;raise exception 'EXPECTED_FAILURE';exception when insufficient_privilege then null;end;
end $test$;
rollback;
select 'RW DORMANT CHECKOUT FOUNDATION / ACL / CONSTRAINTS PASSED';
