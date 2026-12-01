\set ON_ERROR_STOP on
begin;
do $$begin if current_database()<>'rw_warehouse_test' then raise exception 'DISPOSABLE_DATABASE_REQUIRED';end if;end$$;
-- Isolated fixture recreates the existing permissive write shape, with a
-- deliberately broad synthetic membership covering both branches.
create schema if not exists app;
grant usage on schema app to authenticated;
create table public.product_categories(id uuid primary key default gen_random_uuid(),tenant_id uuid not null,branch_id uuid not null,name text not null);
insert into public.products(id,tenant_id,branch_id,sku,stock_deduction_mode) values('00000000-0000-0000-0000-000000000043','00000000-0000-0000-0000-000000000002','00000000-0000-0000-0000-000000000012','LEGACY','recipe_deduction');
insert into public.ingredients values('00000000-0000-0000-0000-000000000053','00000000-0000-0000-0000-000000000002','00000000-0000-0000-0000-000000000012','LEGACY','piece',10,2);
insert into public.recipes(tenant_id,branch_id,product_id,ingredient_id,quantity_per_item) values('00000000-0000-0000-0000-000000000002','00000000-0000-0000-0000-000000000012','00000000-0000-0000-0000-000000000043','00000000-0000-0000-0000-000000000053',1);
insert into public.product_categories(tenant_id,branch_id,name) values
('00000000-0000-0000-0000-000000000001','00000000-0000-0000-0000-000000000011','RW fixture'),
('00000000-0000-0000-0000-000000000002','00000000-0000-0000-0000-000000000012','Legacy fixture');
insert into public.manager_pin_approvals(id,tenant_id,branch_id,requested_by,approved_by,action,target_table,target_id,expires_at) values
('00000000-0000-0000-0000-000000000081','00000000-0000-0000-0000-000000000001','00000000-0000-0000-0000-000000000011','00000000-0000-0000-0000-000000000031','00000000-0000-0000-0000-000000000031','stock_adjustment','stock_movements','00000000-0000-0000-0000-000000000091',now()+interval '5 minutes'),
('00000000-0000-0000-0000-000000000082','00000000-0000-0000-0000-000000000002','00000000-0000-0000-0000-000000000012','00000000-0000-0000-0000-000000000031','00000000-0000-0000-0000-000000000031','stock_adjustment','stock_movements','00000000-0000-0000-0000-000000000092',now()+interval '5 minutes');
insert into public.stock_movements(id,tenant_id,branch_id,ingredient_id,movement_type,quantity_delta,reason,created_by) values
('00000000-0000-0000-0000-000000000091','00000000-0000-0000-0000-000000000001','00000000-0000-0000-0000-000000000011','00000000-0000-0000-0000-000000000051','purchase',1,'synthetic','00000000-0000-0000-0000-000000000031'),
('00000000-0000-0000-0000-000000000092','00000000-0000-0000-0000-000000000002','00000000-0000-0000-0000-000000000012','00000000-0000-0000-0000-000000000053','purchase',1,'synthetic','00000000-0000-0000-0000-000000000031');
do $p$declare tbl text;begin
 foreach tbl in array array['products','ingredients','recipes','stock_movements','manager_pin_approvals','product_categories'] loop
  execute format('alter table public.%I enable row level security',tbl);
  execute format('grant select,insert,update,delete on public.%I to authenticated',tbl);
  execute format('create policy fixture_existing_branch_access on public.%I for all to authenticated using (true) with check (true)',tbl);
 end loop;
end$p$;
\ir ../../../supabase/migrations/20261201035650_rw_inventory_write_fence_default_off.sql
insert into public.rw_live_branch_release(tenant_id,branch_id,stage,approved_by,approval_ref) values
('00000000-0000-0000-0000-000000000001','00000000-0000-0000-0000-000000000011','disabled','00000000-0000-0000-0000-000000000031','synthetic write fence');

set local role authenticated;
do $test$
declare tbl text; n integer; t uuid:='00000000-0000-0000-0000-000000000001'; other_t uuid:='00000000-0000-0000-0000-000000000002'; b uuid:='00000000-0000-0000-0000-000000000011'; row_json jsonb;
begin
 foreach tbl in array array['products','ingredients','recipes','stock_movements','manager_pin_approvals','product_categories'] loop
  execute format('select to_jsonb(x) from public.%I x where tenant_id=$1 limit 1',tbl) into row_json using t;
  if row_json is null then raise exception 'RW_SELECT_REGRESSION:%',tbl;end if;
  execute format('update public.%I set branch_id=branch_id where tenant_id=$1',tbl) using t;
  get diagnostics n=row_count;
  if n<>0 then raise exception 'RW_BROWSER_UPDATE_ALLOWED:%',tbl;end if;
  execute format('delete from public.%I where tenant_id=$1',tbl) using t;
  get diagnostics n=row_count;
  if n<>0 then raise exception 'RW_BROWSER_DELETE_ALLOWED:%',tbl;end if;
  begin
   execute format('insert into public.%I select (jsonb_populate_record(null::public.%I,$1)).*',tbl,tbl) using row_json||jsonb_build_object('id',gen_random_uuid());
   raise exception 'RW_BROWSER_INSERT_ALLOWED:%',tbl;
  exception when insufficient_privilege then null;end;
  execute format('update public.%I set branch_id=branch_id where tenant_id=$1',tbl) using other_t;
  get diagnostics n=row_count;
  if n<>1 then raise exception 'RW_LEGACY_UPDATE_REGRESSION:%',tbl;end if;
 end loop;
 begin
  update public.products set tenant_id=t,branch_id=b where tenant_id=other_t;
  raise exception 'RW_BROWSER_SCOPE_MOVE_ALLOWED';
 exception when insufficient_privilege then null;end;
end $test$;
reset role;
set local role service_role;
update public.ingredients set quantity_on_hand=quantity_on_hand+1 where id='00000000-0000-0000-0000-000000000051';
do $$begin if (select quantity_on_hand from public.ingredients where id='00000000-0000-0000-0000-000000000051')<>11 then raise exception 'RW_CANONICAL_SERVICE_WRITE_REGRESSION';end if;end$$;
reset role;
rollback;
select 'RW ENROLLED INVENTORY BROWSER WRITE FENCE PASSED';
