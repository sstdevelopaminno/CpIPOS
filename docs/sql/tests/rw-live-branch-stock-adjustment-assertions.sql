\set ON_ERROR_STOP on
begin;
do $$begin if current_database()<>'rw_warehouse_test' then raise exception 'DISPOSABLE_DATABASE_REQUIRED';end if;end$$;
-- Mirror the currently observed production manual-adjustment trigger contract.
create function public.rw_stock_approval_fixture() returns trigger language plpgsql set search_path=pg_catalog,public as $$
begin
 if new.movement_type='manual_adjustment' then
  if new.approval_id is null or not exists(select 1 from public.manager_pin_approvals a
   where a.id=new.approval_id and a.action='stock_adjustment' and a.target_table='stock_movements'
    and a.target_id=new.id and a.expires_at>now()) then raise exception 'Stock adjustment approval is invalid or expired.';end if;
 end if;
 return new;
end $$;
create trigger rw_stock_approval_fixture before insert on public.stock_movements for each row execute function public.rw_stock_approval_fixture();
alter table public.rw_live_branch_release add column catalog_enabled boolean not null default false;
\ir ../../../supabase/migrations/20261201035250_rw_live_branch_stock_adjust_v1_default_off.sql
\ir ../../../supabase/migrations/20261201042432_rw_branch_stock_pin_throttle_default_off.sql
-- Production archive columns and order references, isolated to this rollback fixture.
alter table public.products add column updated_at timestamptz not null default now();
alter table public.products add column metadata jsonb not null default '{}'::jsonb;
create table public.orders(id uuid primary key,tenant_id uuid not null,branch_id uuid not null,status text not null);
create table public.order_items(id uuid primary key,tenant_id uuid not null,branch_id uuid not null,order_id uuid not null,product_id uuid not null);
grant select on public.orders,public.order_items to service_role;
grant update(status) on public.orders to service_role;
grant insert,delete on public.order_items to service_role;
insert into public.orders values('00000000-0000-0000-0000-000000000081','00000000-0000-0000-0000-000000000001','00000000-0000-0000-0000-000000000011','draft');
insert into public.order_items values('00000000-0000-0000-0000-000000000082','00000000-0000-0000-0000-000000000001','00000000-0000-0000-0000-000000000011','00000000-0000-0000-0000-000000000081','00000000-0000-0000-0000-000000000042');
create schema if not exists app;
\ir ../../../supabase/migrations/20261201060951_rw_catalog_archive_v1_guarded.sql
\ir ../../../supabase/migrations/20261201055337_rw_reference_cost_v1_default_off.sql
-- Mirror the existing production command-ledger INSERT grant in this rollback fixture only.
grant insert on public.rw_warehouse_commands to service_role;
insert into public.rw_live_branch_release(tenant_id,branch_id,stage,approved_by,approval_ref,catalog_enabled)
 values('00000000-0000-0000-0000-000000000001','00000000-0000-0000-0000-000000000011','readiness','00000000-0000-0000-0000-000000000031','synthetic opening stock gate',true);
do $$begin
 if has_function_privilege('anon','public.rw_live_branch_stock_adjust_v1(uuid,uuid,uuid,uuid,uuid,uuid,text,integer,numeric,text,text)','EXECUTE')
 or has_function_privilege('authenticated','public.rw_live_branch_stock_adjust_v1(uuid,uuid,uuid,uuid,uuid,uuid,text,integer,numeric,text,text)','EXECUTE')
 or has_column_privilege('service_role','public.rw_live_branch_release','branch_stock_adjustment_enabled','UPDATE') then raise exception 'RW_STOCK_PRIVILEGE';end if;
end$$;
do $privileges$begin
 if has_function_privilege('anon','public.rw_branch_stock_pin_limit_v1(uuid,uuid,uuid)','EXECUTE') or has_function_privilege('authenticated','public.rw_branch_stock_pin_limit_v1(uuid,uuid,uuid)','EXECUTE') or has_table_privilege('authenticated','public.rw_branch_stock_pin_limits','SELECT') or has_table_privilege('authenticated','public.rw_branch_stock_pin_limits','UPDATE') or has_table_privilege('service_role','public.rw_branch_stock_pin_limits','DELETE') then raise exception 'RW_PIN_LIMIT_PRIVILEGE';end if;
end $privileges$;
set local role service_role;
do $test$
declare t uuid:='00000000-0000-0000-0000-000000000001'; b uuid:='00000000-0000-0000-0000-000000000011'; a uuid:='00000000-0000-0000-0000-000000000031'; p uuid:='00000000-0000-0000-0000-000000000041';
begin
 begin perform public.rw_branch_stock_pin_limit_v1(t,b,a);raise exception 'EXPECTED_FAILURE';exception when others then if sqlerrm<>'RW_BRANCH_STOCK_NOT_ENABLED' then raise;end if;end;
 begin perform public.rw_live_branch_stock_adjust_v1(t,b,p,a,gen_random_uuid(),a,'count_adjustment',3,null,'count','fixture');raise exception 'EXPECTED_FAILURE';exception when others then if sqlerrm<>'RW_BRANCH_STOCK_NOT_ENABLED' then raise;end if;end;
end $test$;
reset role;
update public.rw_live_branch_release set branch_stock_adjustment_enabled=true where tenant_id='00000000-0000-0000-0000-000000000001';
set local role service_role;
do $throttle$
declare t uuid:='00000000-0000-0000-0000-000000000001'; b uuid:='00000000-0000-0000-0000-000000000011'; a uuid:='00000000-0000-0000-0000-000000000031'; staff uuid:='00000000-0000-0000-0000-000000000032'; res jsonb; n integer;
begin
 for n in 1..10 loop
  res:=public.rw_branch_stock_pin_limit_v1(t,b,a);
  if res->>'ok'<>'true' or (res->>'retry_after_seconds')::integer<>0 then raise exception 'RW_PIN_LIMIT_PREMATURE';end if;
 end loop;
 for n in 1..2 loop
  res:=public.rw_branch_stock_pin_limit_v1(t,b,a);
  if res->>'ok'<>'false' or (res->>'retry_after_seconds')::integer not between 1 and 60 then raise exception 'RW_PIN_LIMIT_BYPASS';end if;
 end loop;
 begin perform public.rw_branch_stock_pin_limit_v1(t,b,staff);raise exception 'EXPECTED_FAILURE';exception when others then if sqlerrm<>'FORBIDDEN_PROCUREMENT' then raise;end if;end;
 begin perform public.rw_branch_stock_pin_limit_v1('00000000-0000-0000-0000-000000000002','00000000-0000-0000-0000-000000000012',a);raise exception 'EXPECTED_FAILURE';exception when others then if sqlerrm<>'FORBIDDEN_PROCUREMENT' then raise;end if;end;
 update public.rw_branch_stock_pin_limits set window_started_at=clock_timestamp()-interval '61 seconds' where tenant_id=t and branch_id=b;
 res:=public.rw_branch_stock_pin_limit_v1(t,b,a);
 if res->>'ok'<>'true' or (select attempts from public.rw_branch_stock_pin_limits where tenant_id=t and branch_id=b)<>1 then raise exception 'RW_PIN_LIMIT_WINDOW_RESET';end if;
end $throttle$;
select 'RW BRANCH STOCK PIN THROTTLE PASSED';
do $test$
declare t uuid:='00000000-0000-0000-0000-000000000001'; b uuid:='00000000-0000-0000-0000-000000000011'; a uuid:='00000000-0000-0000-0000-000000000031'; staff uuid:='00000000-0000-0000-0000-000000000032'; p uuid:='00000000-0000-0000-0000-000000000041'; p2 uuid:='00000000-0000-0000-0000-000000000042'; i uuid:='00000000-0000-0000-0000-000000000051'; i2 uuid:='00000000-0000-0000-0000-000000000052'; req uuid:=gen_random_uuid(); res jsonb; retry jsonb; opening jsonb;
begin
 res:=public.rw_live_branch_stock_adjust_v1(t,b,p,a,req,a,'count_adjustment',3,null,'count correction','fixture');
 if (res->>'quantity_before')::numeric<>10 or (res->>'quantity_after')::numeric<>13 or (res->>'unit_cost_after')::numeric<>2 then raise exception 'RW_STOCK_ADD';end if;
 retry:=public.rw_live_branch_stock_adjust_v1(t,b,p,a,req,a,'count_adjustment',3,null,'count correction','fixture');
 if retry->>'movement_id'<>res->>'movement_id' or retry->>'duplicate_request'<>'true' or (select quantity_on_hand from public.ingredients where id=i)<>13 then raise exception 'RW_STOCK_REPLAY';end if;
 begin perform public.rw_live_branch_stock_adjust_v1(t,b,p,a,req,a,'count_adjustment',4,null,'count correction','fixture');raise exception 'EXPECTED_FAILURE';exception when others then if sqlerrm<>'RW_STOCK_REQUEST_CONFLICT' then raise;end if;end;
 perform public.rw_live_branch_stock_adjust_v1(t,b,p,a,gen_random_uuid(),a,'count_adjustment',-4,null,'damaged count','fixture');
 if (select quantity_on_hand from public.ingredients where id=i)<>9 then raise exception 'RW_STOCK_SUBTRACT';end if;
 begin perform public.rw_live_branch_stock_adjust_v1(t,b,p,a,gen_random_uuid(),a,'count_adjustment',-10,null,'count','fixture');raise exception 'EXPECTED_FAILURE';exception when others then if sqlerrm<>'RW_INSUFFICIENT_STOCK' then raise;end if;end;
 begin perform public.rw_live_branch_stock_adjust_v1(t,b,p2,a,gen_random_uuid(),a,'count_adjustment',1,null,'count','fixture');raise exception 'EXPECTED_FAILURE';exception when others then if sqlerrm<>'RW_STOCK_VALUATION_REVIEW' then raise;end if;end;
 begin perform public.rw_live_branch_stock_adjust_v1(t,b,p2,a,gen_random_uuid(),a,'opening_balance',5,null,'opening','fixture');raise exception 'EXPECTED_FAILURE';exception when others then if sqlerrm<>'RW_INVALID_STOCK_ADJUSTMENT' then raise;end if;end;
 opening:=public.rw_live_branch_stock_adjust_v1(t,b,p2,a,gen_random_uuid(),a,'opening_balance',5,12.50,'verified opening','fixture');
 if (opening->>'value_after')::numeric<>62.50 or (select quantity_on_hand from public.ingredients where id=i2)<>5 or (select avg_unit_cost from public.ingredients where id=i2)<>12.50 then raise exception 'RW_STOCK_OPENING';end if;
 begin perform public.rw_live_branch_stock_adjust_v1(t,b,p2,a,gen_random_uuid(),a,'opening_balance',5,12.50,'opening','fixture');raise exception 'EXPECTED_FAILURE';exception when others then if sqlerrm<>'RW_OPENING_BALANCE_NOT_ALLOWED' then raise;end if;end;
 begin perform public.rw_live_branch_stock_adjust_v1(t,b,p,staff,gen_random_uuid(),a,'count_adjustment',1,null,'count','fixture');raise exception 'EXPECTED_FAILURE';exception when others then if sqlerrm<>'FORBIDDEN_PROCUREMENT' then raise;end if;end;
 begin perform public.rw_live_branch_stock_adjust_v1(t,b,p,a,gen_random_uuid(),staff,'count_adjustment',1,null,'count','fixture');raise exception 'EXPECTED_FAILURE';exception when others then if sqlerrm<>'FORBIDDEN_PROCUREMENT' then raise;end if;end;
 begin perform public.rw_live_branch_stock_adjust_v1('00000000-0000-0000-0000-000000000002','00000000-0000-0000-0000-000000000012',p,a,gen_random_uuid(),a,'count_adjustment',1,null,'count','fixture');raise exception 'EXPECTED_FAILURE';exception when others then if sqlerrm<>'FORBIDDEN_PROCUREMENT' then raise;end if;end;
 if (select count(*) from public.stock_movements where request_id like 'rw-live-adjust:%')<>3 or
 (select count(*) from public.stock_movements m join public.manager_pin_approvals a on a.id=m.approval_id and a.target_id=m.id and a.target_table='stock_movements' and a.consumed_at is not null where m.request_id like 'rw-live-adjust:%')<>3 then raise exception 'RW_STOCK_AUDIT';end if;
 -- Simulate sales retention of a movement without touching the durable RW command ledger.
 delete from public.stock_movements where id=(res->>'movement_id')::uuid;
 retry:=public.rw_live_branch_stock_adjust_v1(t,b,p,a,req,a,'count_adjustment',3,null,'count correction','fixture');
 if retry->>'duplicate_request'<>'true' or retry->>'movement_id'<>res->>'movement_id'
   or (select quantity_on_hand from public.ingredients where id=i)<>9 then raise exception 'RW_STOCK_RETENTION_REPLAY';end if;
 if (select count(*) from public.rw_warehouse_commands where tenant_id=t and payload->>'operation'='branch_stock_adjustment')<>3 then raise exception 'RW_STOCK_COMMAND_LEDGER';end if;
 -- Simulate a historic movement purge and an externally reconciled zero balance.
 -- A new request cannot masquerade as an initial opening on the same SKU.
 delete from public.stock_movements where id=(opening->>'movement_id')::uuid;
 update public.ingredients set quantity_on_hand=0,avg_unit_cost=0 where id=i2;
 begin perform public.rw_live_branch_stock_adjust_v1(t,b,p2,a,gen_random_uuid(),a,'opening_balance',5,12.50,'repeat opening','fixture');raise exception 'EXPECTED_FAILURE';exception when others then if sqlerrm<>'RW_OPENING_BALANCE_NOT_ALLOWED' then raise;end if;end;

end $test$;
do $cost_test$
declare t uuid:='00000000-0000-0000-0000-000000000001'; b uuid:='00000000-0000-0000-0000-000000000011'; a uuid:='00000000-0000-0000-0000-000000000031'; staff uuid:='00000000-0000-0000-0000-000000000032'; p uuid:='00000000-0000-0000-0000-000000000041'; i uuid:='00000000-0000-0000-0000-000000000051'; req uuid:=gen_random_uuid(); ver timestamptz; res jsonb; v_qty numeric; v_cost numeric;
begin
 select updated_at into ver from public.products where id=p;
 select quantity_on_hand,avg_unit_cost into v_qty,v_cost from public.ingredients where id=i;
 if has_function_privilege('authenticated','public.rw_reference_cost_set_v1(uuid,uuid,uuid,uuid,uuid,timestamptz,numeric)','EXECUTE') or has_function_privilege('anon','public.rw_reference_cost_set_v1(uuid,uuid,uuid,uuid,uuid,timestamptz,numeric)','EXECUTE') then raise exception 'RW_COST_PRIVILEGE';end if;
 begin perform public.rw_reference_cost_set_v1(t,b,staff,p,gen_random_uuid(),ver,100);raise exception 'EXPECTED_FAILURE';exception when others then if sqlerrm<>'FORBIDDEN_PROCUREMENT' then raise;end if;end;
 begin perform public.rw_reference_cost_set_v1(t,b,a,p,gen_random_uuid(),ver,-1);raise exception 'EXPECTED_FAILURE';exception when others then if sqlerrm<>'RW_INVALID_REFERENCE_COST' then raise;end if;end;
 res:=public.rw_reference_cost_set_v1(t,b,a,p,req,ver,100.50);
 if (res->>'reference_cost')::numeric<>100.50 or (select (metadata->>'rw_reference_unit_cost')::numeric from public.products where id=p)<>100.50 or not exists(select 1 from public.ingredients where id=i and quantity_on_hand is not distinct from v_qty and avg_unit_cost is not distinct from v_cost) then raise exception 'RW_REFERENCE_COST_VALUATION_ISOLATION';end if;
 res:=public.rw_reference_cost_set_v1(t,b,a,p,req,ver,100.50);
 if res->>'duplicate_request'<>'true' then raise exception 'RW_COST_REPLAY';end if;
 begin perform public.rw_reference_cost_set_v1(t,b,a,p,gen_random_uuid(),ver,200);raise exception 'EXPECTED_FAILURE';exception when others then if sqlerrm<>'RW_COST_PRODUCT_CONFLICT' then raise;end if;end;
end $cost_test$;
select 'RW REFERENCE COST ASSERTIONS PASSED';
do $archive_test$
declare t uuid:='00000000-0000-0000-0000-000000000001'; b uuid:='00000000-0000-0000-0000-000000000011'; a uuid:='00000000-0000-0000-0000-000000000031'; staff uuid:='00000000-0000-0000-0000-000000000032'; p uuid:='00000000-0000-0000-0000-000000000041'; p2 uuid:='00000000-0000-0000-0000-000000000042'; i2 uuid:='00000000-0000-0000-0000-000000000052'; req uuid:=gen_random_uuid(); res jsonb;
begin
 if has_function_privilege('authenticated','public.rw_catalog_archive_v1(uuid,uuid,uuid,uuid,uuid,uuid[])','EXECUTE') or has_function_privilege('anon','public.rw_catalog_archive_v1(uuid,uuid,uuid,uuid,uuid,uuid[])','EXECUTE') then raise exception 'RW_ARCHIVE_PRIVILEGE';end if;
 begin perform public.rw_catalog_archive_v1(t,b,a,a,gen_random_uuid(),array[p2,p]);raise exception 'EXPECTED_FAILURE';exception when others then if sqlerrm<>'RW_ARCHIVE_STOCK_REMAINS' then raise;end if;end;
 if (select deleted_at from public.products where id=p2) is not null then raise exception 'RW_ARCHIVE_PARTIAL';end if;
 begin perform public.rw_catalog_archive_v1(t,b,staff,a,gen_random_uuid(),array[p2]);raise exception 'EXPECTED_FAILURE';exception when others then if sqlerrm<>'FORBIDDEN_PROCUREMENT' then raise;end if;end;
 begin perform public.rw_catalog_archive_v1(t,b,a,a,gen_random_uuid(),array[p2,p2]);raise exception 'EXPECTED_FAILURE';exception when others then if sqlerrm<>'RW_INVALID_ARCHIVE' then raise;end if;end;
 begin perform public.rw_catalog_archive_v1(t,b,a,a,gen_random_uuid(),array['00000000-0000-0000-0000-000000000099'::uuid]);raise exception 'EXPECTED_FAILURE';exception when others then if sqlerrm<>'RW_ARCHIVE_PRODUCT_NOT_FOUND' then raise;end if;end;
 begin perform public.rw_catalog_archive_v1(t,b,a,a,gen_random_uuid(),array[p2]);raise exception 'EXPECTED_FAILURE';exception when others then if sqlerrm<>'RW_ARCHIVE_ORDER_HISTORY' then raise;end if;end;
 update public.orders set status='completed' where id='00000000-0000-0000-0000-000000000081';
 begin perform public.rw_catalog_archive_v1(t,b,a,a,gen_random_uuid(),array[p2]);raise exception 'EXPECTED_FAILURE';exception when others then if sqlerrm<>'RW_ARCHIVE_ORDER_HISTORY' then raise;end if;end;
 -- Synthetic fixture only: simulate a never-sold SKU, not a production cleanup.
 delete from public.order_items where product_id=p2;
 res:=public.rw_catalog_archive_v1(t,b,a,a,req,array[p2]);
 if res->>'archived_count'<>'1' or not exists(select 1 from public.products where id=p2 and deleted_at is not null and not is_active) or not exists(select 1 from public.ingredients where id=i2) or not exists(select 1 from public.recipes where product_id=p2) then raise exception 'RW_ARCHIVE_HISTORY';end if;
 res:=public.rw_catalog_archive_v1(t,b,a,a,req,array[p2]);
 if res->>'duplicate_request'<>'true' then raise exception 'RW_ARCHIVE_REPLAY';end if;
 begin insert into public.order_items values(gen_random_uuid(),t,b,'00000000-0000-0000-0000-000000000081',p2);raise exception 'EXPECTED_FAILURE';exception when others then if sqlerrm<>'RW_ARCHIVED_PRODUCT_NOT_SELLABLE' then raise;end if;end;
 begin perform public.rw_catalog_archive_v1(t,b,a,a,req,array[p]);raise exception 'EXPECTED_FAILURE';exception when others then if sqlerrm<>'RW_ARCHIVE_REQUEST_CONFLICT' then raise;end if;end;
end $archive_test$;
select 'RW CATALOG ARCHIVE ASSERTIONS PASSED';
reset role;
\ir rw-quantity-only-opening-assertions.sql
rollback;
select 'RW BRANCH STOCK ADJUSTMENT ASSERTIONS PASSED';
