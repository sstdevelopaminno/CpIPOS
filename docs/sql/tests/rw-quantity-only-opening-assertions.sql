-- Included inside the rollback-only RW branch stock fixture, after existing tests.
do $$begin if current_database()<>'rw_warehouse_test' then raise exception 'DISPOSABLE_DATABASE_REQUIRED';end if;end$$;
create table if not exists public.audit_logs(
 id uuid primary key default gen_random_uuid(),tenant_id uuid,branch_id uuid,
 actor_user_id uuid,actor_role text not null,action text not null,target_table text not null,target_id uuid,
 metadata jsonb not null default '{}'::jsonb,before_data jsonb not null default '{}'::jsonb,after_data jsonb not null default '{}'::jsonb
);
grant select,insert on public.audit_logs to service_role;
alter table public.products add column if not exists sell_unit text not null default 'unit', add column if not exists name text not null default 'Synthetic product';
-- Synthetic product and separate-tenant product; never use customer records.
insert into public.products(id,tenant_id,branch_id,sku,stock_deduction_mode) values
 ('00000000-0000-0000-0000-000000000043','00000000-0000-0000-0000-000000000001','00000000-0000-0000-0000-000000000011','PENDING','recipe_deduction'),
 ('00000000-0000-0000-0000-000000000044','00000000-0000-0000-0000-000000000002','00000000-0000-0000-0000-000000000012','FOREIGN','recipe_deduction');
insert into public.ingredients(id,tenant_id,branch_id,name,base_unit,quantity_on_hand,avg_unit_cost) values
 ('00000000-0000-0000-0000-000000000053','00000000-0000-0000-0000-000000000001','00000000-0000-0000-0000-000000000011','STOCK:PENDING','piece',0,0),
 ('00000000-0000-0000-0000-000000000054','00000000-0000-0000-0000-000000000002','00000000-0000-0000-0000-000000000012','STOCK:FOREIGN','piece',9,3);
insert into public.recipes(tenant_id,branch_id,product_id,ingredient_id,quantity_per_item) values
 ('00000000-0000-0000-0000-000000000001','00000000-0000-0000-0000-000000000011','00000000-0000-0000-0000-000000000043','00000000-0000-0000-0000-000000000053',1),
 ('00000000-0000-0000-0000-000000000002','00000000-0000-0000-0000-000000000012','00000000-0000-0000-0000-000000000044','00000000-0000-0000-0000-000000000054',1);
-- Source manifest for single and bulk fixture rows.
update public.products set metadata='{"catalog_count_source":{"unit":"unit","counted_quantity":8,"sources":[{"batch":1,"line":1,"qty":8}]}}'::jsonb where id='00000000-0000-0000-0000-000000000043';
insert into public.products(id,tenant_id,branch_id,sku,stock_deduction_mode,metadata) values
 ('00000000-0000-0000-0000-000000000045','00000000-0000-0000-0000-000000000001','00000000-0000-0000-0000-000000000011','BULK-A','recipe_deduction','{"catalog_count_source":{"unit":"unit","counted_quantity":3,"sources":[{"batch":53,"lines":[4,5],"qty":3}]}}'),
 ('00000000-0000-0000-0000-000000000046','00000000-0000-0000-0000-000000000001','00000000-0000-0000-0000-000000000011','BULK-B','recipe_deduction','{"catalog_count_source":{"unit":"unit","counted_quantity":5,"sources":[{"batch":1,"line":"2.1","qty":5}]}}');
insert into public.ingredients(id,tenant_id,branch_id,name,base_unit,quantity_on_hand,avg_unit_cost) values
 ('00000000-0000-0000-0000-000000000055','00000000-0000-0000-0000-000000000001','00000000-0000-0000-0000-000000000011','STOCK:BULK-A','piece',0,0),
 ('00000000-0000-0000-0000-000000000056','00000000-0000-0000-0000-000000000001','00000000-0000-0000-0000-000000000011','STOCK:BULK-B','piece',0,0);
insert into public.recipes(tenant_id,branch_id,product_id,ingredient_id,quantity_per_item) values
 ('00000000-0000-0000-0000-000000000001','00000000-0000-0000-0000-000000000011','00000000-0000-0000-0000-000000000045','00000000-0000-0000-0000-000000000055',1),
 ('00000000-0000-0000-0000-000000000001','00000000-0000-0000-0000-000000000011','00000000-0000-0000-0000-000000000046','00000000-0000-0000-0000-000000000056',1);
-- Count the later GL zero-difference fixture before approving the source snapshot.
-- This SKU must remain unopened until the GL-specific test.
insert into public.products(id,tenant_id,branch_id,sku,stock_deduction_mode,metadata) values
 ('00000000-0000-0000-0000-000000000047','00000000-0000-0000-0000-000000000001','00000000-0000-0000-0000-000000000011','ZERO-DELTA','recipe_deduction','{"catalog_count_source":{"unit":"unit","counted_quantity":4,"sources":[{"batch":90,"line":1,"qty":4}]}}');
insert into public.ingredients(id,tenant_id,branch_id,name,base_unit,quantity_on_hand,avg_unit_cost) values
 ('00000000-0000-0000-0000-000000000057','00000000-0000-0000-0000-000000000001','00000000-0000-0000-0000-000000000011','STOCK:ZERO-DELTA','piece',0,0);
insert into public.recipes(tenant_id,branch_id,product_id,ingredient_id,quantity_per_item) values
 ('00000000-0000-0000-0000-000000000001','00000000-0000-0000-0000-000000000011','00000000-0000-0000-0000-000000000047','00000000-0000-0000-0000-000000000057',1);
\ir ../rw-quantity-only-opening-candidate.sql
do $priv$
begin
 if has_function_privilege('anon','public.rw_quantity_only_opening_v1(uuid,uuid,uuid,uuid,uuid,uuid,integer,timestamptz,text)','EXECUTE')
 or has_function_privilege('authenticated','public.rw_quantity_only_opening_v1(uuid,uuid,uuid,uuid,uuid,uuid,integer,timestamptz,text)','EXECUTE')
 or not has_function_privilege('service_role','public.rw_quantity_only_opening_v1(uuid,uuid,uuid,uuid,uuid,uuid,integer,timestamptz,text)','EXECUTE')
 or has_table_privilege('authenticated','public.rw_quantity_only_openings_v1','SELECT')
 or has_table_privilege('service_role','public.rw_quantity_only_openings_v1','INSERT')
 or pg_has_role('service_role','cpi_rw_opening_ledger_writer','MEMBER')
 or has_function_privilege('authenticated','app.rw_insert_opening_ledger_v1(uuid,uuid,uuid,uuid,uuid,uuid,integer,text,uuid,uuid)','EXECUTE')
 or has_table_privilege('service_role','public.rw_quantity_only_openings_v1','UPDATE')
 or has_table_privilege('service_role','public.rw_quantity_only_openings_v1','DELETE')
 or has_column_privilege('service_role','public.rw_live_branch_release','quantity_only_opening_enabled','UPDATE')
 or has_column_privilege('service_role','public.rw_live_branch_release','quantity_only_cost_resolution_enabled','UPDATE')
 then raise exception 'RW_QUANTITY_ONLY_PRIVILEGE';end if;
end $priv$;
set local role service_role;
do $off$
declare v timestamptz; summary jsonb;
begin
 summary:=public.rw_opening_valuation_status_v1('00000000-0000-0000-0000-000000000001','00000000-0000-0000-0000-000000000011','00000000-0000-0000-0000-000000000031');
 if summary->>'opening_accounting_status' is distinct from 'no_recorded_openings'
 or summary->'opening_gl_reconciled' is distinct from 'false'::jsonb
 or summary->'known_opening_value_minor' is distinct from 'null'::jsonb
 or summary->'opening_total_value_minor' is distinct from 'null'::jsonb then raise exception 'RW_EMPTY_OPENING_ACCOUNTING';end if;
 select updated_at into v from public.products where id='00000000-0000-0000-0000-000000000043';
 begin perform public.rw_quantity_only_opening_v1('00000000-0000-0000-0000-000000000001','00000000-0000-0000-0000-000000000011','00000000-0000-0000-0000-000000000043','00000000-0000-0000-0000-000000000031',gen_random_uuid(),'00000000-0000-0000-0000-000000000031',8,v,'fixture:count:1');raise exception 'EXPECTED_FAILURE';
 exception when others then if sqlerrm<>'RW_QUANTITY_ONLY_OPENING_NOT_ENABLED' then raise;end if;end;
end $off$;
reset role;
update public.rw_live_branch_release set quantity_only_opening_enabled=true where tenant_id='00000000-0000-0000-0000-000000000001' and branch_id='00000000-0000-0000-0000-000000000011';
set local role service_role;
do $$begin
 begin perform public.rw_quantity_only_opening_v1('00000000-0000-0000-0000-000000000001','00000000-0000-0000-0000-000000000011','00000000-0000-0000-0000-000000000043','00000000-0000-0000-0000-000000000031',gen_random_uuid(),'00000000-0000-0000-0000-000000000031',8,(select updated_at from public.products where id='00000000-0000-0000-0000-000000000043'),'fixture missing approval');raise exception 'EXPECTED_FAILURE';exception when others then if sqlerrm<>'RW_OPENING_MANIFEST_NOT_APPROVED' then raise;end if;end;
end$$;
reset role;
-- Owner-only snapshot approval in this disposable fixture.
insert into public.rw_quantity_only_approved_manifests_v1(tenant_id,branch_id,approved_sha256,manifest,approval_ref)
select tenant_id,branch_id,encode(sha256(convert_to(manifest::text,'UTF8')),'hex'),manifest,'synthetic approved count'
from (select tenant_id,branch_id,jsonb_agg(jsonb_build_object('id',id,'sku',sku,'name',name,'unit',sell_unit,'source',metadata->'catalog_count_source') order by id) as manifest
 from public.products where metadata ? 'catalog_count_source' and is_active and deleted_at is null
 and tenant_id='00000000-0000-0000-0000-000000000001' and branch_id='00000000-0000-0000-0000-000000000011' group by tenant_id,branch_id) s;

do $$begin
 if has_table_privilege('service_role','public.rw_quantity_only_approved_manifests_v1','INSERT,UPDATE,DELETE,TRUNCATE') or has_table_privilege('authenticated','public.rw_quantity_only_approved_manifests_v1','SELECT') then raise exception 'RW_MANIFEST_ACL';end if;
 begin update public.rw_quantity_only_approved_manifests_v1 set approved_sha256=repeat('0',64);raise exception 'EXPECTED_FAILURE';exception when check_violation then null;end;
end$$;
set local role service_role;
do $test$
declare
 t uuid:='00000000-0000-0000-0000-000000000001'; b uuid:='00000000-0000-0000-0000-000000000011';
 a uuid:='00000000-0000-0000-0000-000000000031'; staff uuid:='00000000-0000-0000-0000-000000000032';
 p uuid:='00000000-0000-0000-0000-000000000043'; i uuid:='00000000-0000-0000-0000-000000000053';
 foreign_p uuid:='00000000-0000-0000-0000-000000000044'; foreign_i uuid:='00000000-0000-0000-0000-000000000054';
 req uuid:=gen_random_uuid(); v timestamptz; fresh timestamptz; res jsonb; retry jsonb;
begin
 select updated_at into v from public.products where id=p;
 -- Changed source or a newly sourced SKU must not join an approved snapshot.
 begin
  update public.products set metadata=jsonb_set(metadata,'{catalog_count_source,sources,0,line}','2'::jsonb) where id=p;
  perform public.rw_quantity_only_opening_v1(t,b,p,a,gen_random_uuid(),a,8,(select updated_at from public.products where id=p),'fixture changed source');
  raise exception 'EXPECTED_FAILURE';
 exception when others then if sqlerrm<>'RW_OPENING_MANIFEST_MISMATCH' then raise;end if;end;
 begin
  update public.products set metadata=(select metadata from public.products where id=p) where id='00000000-0000-0000-0000-000000000041';
  perform public.rw_quantity_only_opening_v1(t,b,'00000000-0000-0000-0000-000000000041',a,gen_random_uuid(),a,8,(select updated_at from public.products where id='00000000-0000-0000-0000-000000000041'),'fixture unapproved product');
  raise exception 'EXPECTED_FAILURE';
 exception when others then if sqlerrm<>'RW_OPENING_MANIFEST_MISMATCH' then raise;end if;end;
 begin perform public.rw_quantity_only_opening_v1(t,b,p,staff,gen_random_uuid(),a,8,v,'fixture:count:1');raise exception 'EXPECTED_FAILURE';exception when others then if sqlerrm<>'FORBIDDEN_PROCUREMENT' then raise;end if;end;
 begin perform public.rw_quantity_only_opening_v1(t,b,p,a,gen_random_uuid(),staff,8,v,'fixture:count:1');raise exception 'EXPECTED_FAILURE';exception when others then if sqlerrm<>'FORBIDDEN_PROCUREMENT' then raise;end if;end;
 begin perform public.rw_quantity_only_opening_v1(t,b,foreign_p,a,gen_random_uuid(),a,8,v,'fixture:count:1');raise exception 'EXPECTED_FAILURE';exception when others then if sqlerrm<>'RW_STOCK_PRODUCT_NOT_FOUND' then raise;end if;end;
 begin perform public.rw_quantity_only_opening_v1(t,b,p,a,gen_random_uuid(),a,0,v,'fixture:count:1');raise exception 'EXPECTED_FAILURE';exception when others then if sqlerrm<>'RW_INVALID_QUANTITY_ONLY_OPENING' then raise;end if;end;
 begin perform public.rw_quantity_only_opening_v1(t,b,p,a,gen_random_uuid(),a,8,v-interval '1 day','fixture:count:1');raise exception 'EXPECTED_FAILURE';exception when others then if sqlerrm<>'RW_STOCK_PRODUCT_CONFLICT' then raise;end if;end;
 -- Direct ledger INSERT is denied by ACL, not only by evidence trigger.
 begin
  insert into public.rw_quantity_only_openings_v1(product_id,ingredient_id,tenant_id,branch_id,request_id,movement_id,quantity,evidence,actor_id,approver_id)
  values(p,i,t,b,gen_random_uuid(),gen_random_uuid(),8,'fixture:forged',a,a);
  raise exception 'EXPECTED_FAILURE';
 exception when insufficient_privilege then null;end;
 begin perform app.rw_insert_opening_ledger_v1(p,i,t,b,gen_random_uuid(),gen_random_uuid(),8,'fixture:forged',a,a);raise exception 'EXPECTED_FAILURE';exception when others then if sqlerrm<>'RW_OPENING_LEDGER_EVIDENCE_REQUIRED' then raise;end if;end;
 res:=public.rw_quantity_only_opening_v1(t,b,p,a,req,a,8,v,'fixture:count:1');
 retry:=public.rw_opening_valuation_status_v1(t,b,a);
 if retry->>'opening_accounting_status' is distinct from 'pending_cost'
 or retry->'known_opening_value_minor' is distinct from 'null'::jsonb
 or retry->'opening_total_value_minor' is distinct from 'null'::jsonb
 or retry->'opening_gl_reconciled' is distinct from 'false'::jsonb then raise exception 'RW_PENDING_OPENING_ACCOUNTING';end if;
 if res->>'valuation_status'<>'pending_cost'
 or not exists(select 1 from public.products where id=p and metadata->>'rw_opening_valuation_status'='pending_cost') or res->'unit_cost_after' is distinct from 'null'::jsonb or res->'value_after' is distinct from 'null'::jsonb
 or (res->>'quantity_after')::integer<>8
 or not exists(select 1 from public.ingredients where id=i and quantity_on_hand=8 and avg_unit_cost=0)
 or not exists(select 1 from public.rw_quantity_only_openings_v1 where product_id=p and ingredient_id=i and tenant_id=t and branch_id=b and quantity=8)
 or not exists(select 1 from public.ingredients where id=foreign_i and quantity_on_hand=9 and avg_unit_cost=3)
 then raise exception 'RW_QUANTITY_ONLY_BALANCE';end if;
 retry:=public.rw_quantity_only_opening_v1(t,b,p,a,req,a,8,v,'fixture:count:1');
 if retry->>'duplicate_request'<>'true' or retry->>'movement_id'<>res->>'movement_id' then raise exception 'RW_QUANTITY_ONLY_REPLAY';end if;
 begin perform public.rw_quantity_only_opening_v1(t,b,p,a,req,a,9,v,'fixture:count:1');raise exception 'EXPECTED_FAILURE';exception when others then if sqlerrm<>'RW_STOCK_REQUEST_CONFLICT' then raise;end if;end;
 select updated_at into fresh from public.products where id=p;
 begin perform public.rw_quantity_only_opening_v1(t,b,p,a,gen_random_uuid(),a,8,fresh,'fixture:count:1');raise exception 'EXPECTED_FAILURE';exception when others then if sqlerrm<>'RW_OPENING_BALANCE_NOT_ALLOWED' then raise;end if;end;
 begin
  insert into public.rw_quantity_only_resolutions_v1(product_id,ingredient_id,tenant_id,branch_id,request_id,unit_cost,evidence,actor_id)
  values(p,i,t,b,gen_random_uuid(),2.50,'fixture:forged',a);
  raise exception 'EXPECTED_FAILURE';
 exception when insufficient_privilege then null;end;
 begin perform app.rw_insert_resolution_ledger_v1(p,i,t,b,gen_random_uuid(),2.50,'fixture:forged',a);raise exception 'EXPECTED_FAILURE';exception when others then if sqlerrm<>'RW_QUANTITY_ONLY_COST_NOT_ENABLED' then raise;end if;end;
 begin perform public.rw_quantity_only_resolve_cost_v1(t,b,p,a,gen_random_uuid(),fresh,2.50,'fixture:cost must remain off');raise exception 'EXPECTED_FAILURE';exception when others then if sqlerrm<>'RW_QUANTITY_ONLY_COST_NOT_ENABLED' then raise;end if;end;
 begin delete from public.stock_movements where id=(res->>'movement_id')::uuid;raise exception 'EXPECTED_FAILURE';exception when others then if sqlerrm<>'RW_OPENING_COST_PENDING' then raise;end if;end;
 begin update public.ingredients set quantity_on_hand=7 where id=i;raise exception 'EXPECTED_FAILURE';exception when others then if sqlerrm<>'RW_OPENING_COST_PENDING' then raise;end if;end;
 begin update public.ingredients set avg_unit_cost=2 where id=i;raise exception 'EXPECTED_FAILURE';exception when others then if sqlerrm<>'RW_OPENING_COST_PENDING' then raise;end if;end;
 begin update public.products set metadata=metadata-'rw_opening_valuation_status' where id=p;raise exception 'EXPECTED_FAILURE';exception when others then if sqlerrm<>'RW_OPENING_COST_PENDING' then raise;end if;end;
 begin update public.products set metadata=metadata-'catalog_count_source' where id=p;raise exception 'EXPECTED_FAILURE';exception when others then if sqlerrm<>'RW_OPENING_COST_PENDING' then raise;end if;end;
 begin update public.products set is_active=false where id=p;raise exception 'EXPECTED_FAILURE';exception when others then if sqlerrm<>'RW_OPENING_COST_PENDING' then raise;end if;end;
 begin insert into public.order_items values(gen_random_uuid(),t,b,'00000000-0000-0000-0000-000000000081',p);raise exception 'EXPECTED_FAILURE';exception when others then if sqlerrm<>'RW_OPENING_COST_PENDING' then raise;end if;end;
 begin insert into public.stock_movements(tenant_id,branch_id,ingredient_id,movement_type,quantity_delta,reason,created_by)
 values(t,b,i,'purchase',1,'fixture alternate writer',a);raise exception 'EXPECTED_FAILURE';exception when others then if sqlerrm<>'RW_OPENING_COST_PENDING' then raise;end if;end;
 begin update public.stock_movements set quantity_delta=9 where id=(res->>'movement_id')::uuid;raise exception 'EXPECTED_FAILURE';exception when others then if sqlerrm<>'RW_OPENING_COST_PENDING' then raise;end if;end;
 if (select count(*) from public.stock_movements m join public.manager_pin_approvals a1 on a1.id=m.approval_id and a1.target_id=m.id and a1.consumed_at is not null where m.request_id='rw-live-adjust:'||req::text and m.quantity_delta=8)<>1
 or (select count(*) from public.audit_logs where target_id=p and action='rw_quantity_only_opening')<>1
 or (select count(*) from public.rw_warehouse_commands where tenant_id=t and request_id=req)<>1
 then raise exception 'RW_QUANTITY_ONLY_AUDIT';end if;
end $test$;
reset role;
do $recipe$begin
 begin delete from public.recipes where product_id='00000000-0000-0000-0000-000000000043';raise exception 'EXPECTED_FAILURE';exception when others then if sqlerrm<>'RW_OPENING_COST_PENDING' then raise;end if;end;
end $recipe$;
-- A mismatched supplied scope must not bypass quarantine on either referenced row.
-- These sequential assertions do not prove inter-session locking.
do $actual_scope$
declare foreign_t uuid:='00000000-0000-0000-0000-000000000002'; foreign_b uuid:='00000000-0000-0000-0000-000000000012';
 pending_p uuid:='00000000-0000-0000-0000-000000000043'; pending_i uuid:='00000000-0000-0000-0000-000000000053';
 foreign_p uuid:='00000000-0000-0000-0000-000000000044'; foreign_i uuid:='00000000-0000-0000-0000-000000000054';
begin
 begin insert into public.recipes(tenant_id,branch_id,product_id,ingredient_id,quantity_per_item)
 values(foreign_t,foreign_b,pending_p,foreign_i,1);raise exception 'EXPECTED_FAILURE';exception when others then if sqlerrm<>'RW_OPENING_COST_PENDING' then raise;end if;end;
 begin update public.recipes set ingredient_id=pending_i where product_id=foreign_p;raise exception 'EXPECTED_FAILURE';exception when others then if sqlerrm<>'RW_OPENING_COST_PENDING' then raise;end if;end;
 begin insert into public.stock_movements(tenant_id,branch_id,ingredient_id,movement_type,quantity_delta,reason,created_by)
 values(foreign_t,foreign_b,pending_i,'purchase',1,'fixture mismatched scope','00000000-0000-0000-0000-000000000031');raise exception 'EXPECTED_FAILURE';exception when others then if sqlerrm<>'RW_OPENING_COST_PENDING' then raise;end if;end;
 if not exists(select 1 from public.recipes where product_id=foreign_p and ingredient_id=foreign_i) then raise exception 'RW_FOREIGN_RECIPE_CHANGED';end if;
end $actual_scope$;
-- The quarantine remains effective when rollout is switched off.
update public.rw_live_branch_release set quantity_only_opening_enabled=false where tenant_id='00000000-0000-0000-0000-000000000001';
set local role service_role;
do $quarantine$begin
 begin update public.ingredients set quantity_on_hand=0 where id='00000000-0000-0000-0000-000000000053';raise exception 'EXPECTED_FAILURE';exception when others then if sqlerrm<>'RW_OPENING_COST_PENDING' then raise;end if;end;
 begin insert into public.order_items values(gen_random_uuid(),'00000000-0000-0000-0000-000000000001','00000000-0000-0000-0000-000000000011','00000000-0000-0000-0000-000000000081','00000000-0000-0000-0000-000000000043');raise exception 'EXPECTED_FAILURE';exception when others then if sqlerrm<>'RW_OPENING_COST_PENDING' then raise;end if;end;
 begin insert into public.order_items values(gen_random_uuid(),'00000000-0000-0000-0000-000000000002','00000000-0000-0000-0000-000000000012','00000000-0000-0000-0000-000000000081','00000000-0000-0000-0000-000000000043');raise exception 'EXPECTED_FAILURE';exception when others then if sqlerrm<>'RW_OPENING_COST_PENDING' then raise;end if;end;
 if exists(select 1 from public.order_items where product_id='00000000-0000-0000-0000-000000000043') then raise exception 'RW_PENDING_ORDER_SIDE_EFFECT';end if;
end $quarantine$;
reset role;
-- Restore both gates in fixture only; cost must be positive, scoped, evidenced and idempotent.
update public.rw_live_branch_release set quantity_only_opening_enabled=true,quantity_only_cost_resolution_enabled=true where tenant_id='00000000-0000-0000-0000-000000000001';
set local role service_role;
do $cost$
declare
 t uuid:='00000000-0000-0000-0000-000000000001'; b uuid:='00000000-0000-0000-0000-000000000011';
 a uuid:='00000000-0000-0000-0000-000000000031'; staff uuid:='00000000-0000-0000-0000-000000000032';
 p uuid:='00000000-0000-0000-0000-000000000043'; i uuid:='00000000-0000-0000-0000-000000000053';
 v timestamptz; fresh timestamptz; req uuid:=gen_random_uuid(); res jsonb; retry jsonb;
begin
 if has_function_privilege('authenticated','public.rw_quantity_only_resolve_cost_v1(uuid,uuid,uuid,uuid,uuid,timestamptz,numeric,text)','EXECUTE')
 or has_function_privilege('anon','public.rw_quantity_only_resolve_cost_v1(uuid,uuid,uuid,uuid,uuid,timestamptz,numeric,text)','EXECUTE')
 or has_table_privilege('authenticated','public.rw_quantity_only_resolutions_v1','SELECT')
 or has_table_privilege('service_role','public.rw_quantity_only_resolutions_v1','INSERT')
 or has_function_privilege('authenticated','app.rw_insert_resolution_ledger_v1(uuid,uuid,uuid,uuid,uuid,numeric,text,uuid)','EXECUTE')
 or has_table_privilege('service_role','public.rw_quantity_only_resolutions_v1','DELETE')
 or has_table_privilege('service_role','public.rw_quantity_only_resolutions_v1','UPDATE')
 then raise exception 'RW_COST_PRIVILEGE';end if;
 select updated_at into v from public.products where id=p;
 begin perform public.rw_quantity_only_resolve_cost_v1(t,b,p,staff,gen_random_uuid(),v,2.50,'fixture:invoice');raise exception 'EXPECTED_FAILURE';exception when others then if sqlerrm<>'FORBIDDEN_PROCUREMENT' then raise;end if;end;
 begin perform public.rw_quantity_only_resolve_cost_v1(t,b,p,a,gen_random_uuid(),v,0,'fixture:invoice');raise exception 'EXPECTED_FAILURE';exception when others then if sqlerrm<>'RW_INVALID_QUANTITY_ONLY_COST' then raise;end if;end;
 begin perform public.rw_quantity_only_resolve_cost_v1(t,b,'00000000-0000-0000-0000-000000000044',a,gen_random_uuid(),v,2.50,'fixture:invoice');raise exception 'EXPECTED_FAILURE';exception when others then if sqlerrm<>'RW_STOCK_PRODUCT_NOT_FOUND' then raise;end if;end;
 -- Even a paired command/audit cannot commit a resolution lacking the cost update.
 begin
  declare forged uuid:=gen_random_uuid(); original uuid; fabricated jsonb;
  begin
   select movement_id into original from public.rw_quantity_only_openings_v1 where product_id=p;
   fabricated:=jsonb_build_object('movement_id',original,'valuation_status','valued');
   insert into public.rw_warehouse_commands(tenant_id,request_id,actor_id,payload,result) values(t,forged,a,jsonb_build_object('operation','quantity_only_cost_resolution','branch',b,'product',p,'unit_cost',2.50,'evidence','fixture:incomplete'),fabricated);
   insert into public.audit_logs(tenant_id,branch_id,actor_user_id,actor_role,action,target_table,target_id,metadata,before_data,after_data) values(t,b,a,'owner','rw_quantity_only_cost_resolution','products',p,jsonb_build_object('request_id',forged,'opening_request_id',(select request_id from public.rw_quantity_only_openings_v1 where product_id=p)),'{}',fabricated);
   perform app.rw_insert_resolution_ledger_v1(p,i,t,b,forged,2.50,'fixture:incomplete',a);
   set constraints public.trg_rw_resolution_commit immediate;
   raise exception 'EXPECTED_FAILURE';
  end;
 exception when others then if sqlerrm<>'RW_OPENING_RESOLUTION_INCOMPLETE' then raise;end if;end;
 if exists(select 1 from public.rw_quantity_only_resolutions_v1 where product_id=p) then raise exception 'RW_FORGED_RESOLUTION_PERSISTED';end if;
 res:=public.rw_quantity_only_resolve_cost_v1(t,b,p,a,req,v,2.50,'fixture:invoice');
 -- Fire the same deferred constraint that executes at an actual RPC commit.
 set constraints public.trg_rw_resolution_commit immediate;
 set constraints public.trg_rw_resolution_commit deferred;
 if res->>'valuation_status'<>'valued'
 or exists(select 1 from public.products where id=p and metadata ? 'rw_opening_valuation_status') or (res->>'quantity_after')::numeric<>8 or (res->>'value_after')::numeric<>20
 or not exists(select 1 from public.ingredients where id=i and quantity_on_hand=8 and avg_unit_cost=2.50)
 or (select count(*) from public.stock_movements where ingredient_id=i)<>1
 or (select count(*) from public.audit_logs where target_id=p and action='rw_quantity_only_cost_resolution')<>1
 then raise exception 'RW_COST_RESOLUTION';end if;
 retry:=public.rw_quantity_only_resolve_cost_v1(t,b,p,a,req,v,2.50,'fixture:invoice');
 if retry->>'duplicate_request'<>'true' or retry->>'movement_id'<>res->>'movement_id' then raise exception 'RW_COST_REPLAY';end if;
 select updated_at into fresh from public.products where id=p;
 begin perform public.rw_quantity_only_resolve_cost_v1(t,b,p,a,gen_random_uuid(),fresh,3,'fixture:invoice');raise exception 'EXPECTED_FAILURE';exception when others then if sqlerrm<>'RW_OPENING_NOT_PENDING' then raise;end if;end;
 -- A resolved item is released from quarantine; existing adjustment rules still apply.
 perform public.rw_live_branch_stock_adjust_v1(t,b,p,a,gen_random_uuid(),a,'count_adjustment',1,null,'fixture count','fixture:resolved');
 if not exists(select 1 from public.ingredients where id=i and quantity_on_hand=9 and avg_unit_cost=2.50) then raise exception 'RW_COST_RELEASE';end if;
 -- Opening value remains 8 x 2.50 = 2000 satang even after stock increases to 9.
 res:=public.rw_opening_valuation_status_v1(t,b,a);
 if res->'opening_valuation_complete' is distinct from 'true'::jsonb
 or res->'known_opening_value_minor' is distinct from '"2000"'::jsonb
 or res->'opening_total_value_minor' is distinct from '"2000"'::jsonb
 or res->>'opening_accounting_status' is distinct from 'gl_evidence_required'
 or res->'opening_gl_reconciled' is distinct from 'false'::jsonb then raise exception 'RW_RESOLVED_OPENING_ACCOUNTING';end if;
 begin perform public.rw_opening_valuation_status_v1(t,b,staff);raise exception 'EXPECTED_FAILURE';exception when others then if sqlerrm<>'FORBIDDEN_PROCUREMENT' then raise;end if;end;
end $cost$;
reset role;
set local role service_role;
do $bulk$
declare
 t uuid:='00000000-0000-0000-0000-000000000001'; b uuid:='00000000-0000-0000-0000-000000000011';
 a uuid:='00000000-0000-0000-0000-000000000031'; p1 uuid:='00000000-0000-0000-0000-000000000045'; p2 uuid:='00000000-0000-0000-0000-000000000046';
 v1 timestamptz;v2 timestamptz;r1 jsonb;r2 jsonb;rows jsonb;res jsonb;summary jsonb;
begin
 if has_function_privilege('authenticated','public.rw_quantity_only_open_bulk_v1(uuid,uuid,uuid,jsonb)','EXECUTE')
 or has_function_privilege('anon','public.rw_opening_valuation_status_v1(uuid,uuid,uuid)','EXECUTE') then raise exception 'RW_BULK_PRIVILEGE';end if;
 select updated_at into v1 from public.products where id=p1;
 select updated_at into v2 from public.products where id=p2;
 r1:=jsonb_build_object('productId',p1,'requestId',gen_random_uuid(),'expectedUpdatedAt',v1,'sellUnit','unit','quantity',3,'evidence','fixture batch A');
 r2:=jsonb_build_object('productId',p2,'requestId',gen_random_uuid(),'expectedUpdatedAt',v2,'sellUnit','unit','quantity',5,'evidence','fixture batch B');
 begin perform public.rw_quantity_only_open_bulk_v1(t,b,a,jsonb_build_array(r1,r1));raise exception 'EXPECTED_FAILURE';exception when others then if sqlerrm<>'RW_INVALID_QUANTITY_ONLY_BULK' then raise;end if;end;
 begin perform public.rw_quantity_only_open_bulk_v1(t,b,a,jsonb_build_array(r1,r2||'{"quantity":6}'::jsonb));raise exception 'EXPECTED_FAILURE';exception when others then if sqlerrm<>'RW_OPENING_EVIDENCE_MISMATCH' then raise;end if;end;
 if exists(select 1 from public.rw_quantity_only_openings_v1 where product_id in (p1,p2)) or exists(select 1 from public.ingredients where id in ('00000000-0000-0000-0000-000000000055','00000000-0000-0000-0000-000000000056') and quantity_on_hand<>0) then raise exception 'RW_BULK_ATOMICITY';end if;
 rows:=jsonb_build_array(r2,r1);
 res:=public.rw_quantity_only_open_bulk_v1(t,b,a,rows);
 if (res->>'row_count')::integer<>2 then raise exception 'RW_BULK_COUNT';end if;
 res:=public.rw_quantity_only_open_bulk_v1(t,b,a,rows);
 if exists(select 1 from jsonb_array_elements(res->'results') j where j->>'duplicate_request' is distinct from 'true') then raise exception 'RW_BULK_REPLAY';end if;
 if (select count(*) from public.stock_movements where ref_id in (p1,p2))<>2 or (select count(*) from public.audit_logs where target_id in (p1,p2) and action='rw_quantity_only_opening')<>2 then raise exception 'RW_BULK_AUDIT';end if;
 summary:=public.rw_opening_valuation_status_v1(t,b,a);
 if summary->>'opening_valuation_complete' is distinct from 'false' or (summary->>'pending_openings')::integer<>2 or (summary->>'resolved_openings')::integer<>1 then raise exception 'RW_PENDING_VALUATION_SIGNAL';end if;
 if summary->'known_opening_value_minor' is distinct from '"2000"'::jsonb
 or summary->'opening_total_value_minor' is distinct from 'null'::jsonb
 or summary->>'opening_accounting_status' is distinct from 'pending_cost'
 or summary->'opening_gl_reconciled' is distinct from 'false'::jsonb then raise exception 'RW_PARTIAL_OPENING_ACCOUNTING';end if;
 if public.rw_recovered_opening_quantity_v1('{"catalog_count_source":{"unit":"unit","counted_quantity":4,"sources":[{"batch":1,"line":1,"qty":2},{"batch":1,"lines":[1],"qty":2}]}}','unit') is not null then raise exception 'RW_DUPLICATE_SOURCE_ACCEPTED';end if;
end $bulk$;
reset role;
select 'RW APPROVED MANIFEST HASH / ACL / MISSING / CHANGED / EXCLUDED SKU PASSED';
select 'RW QUANTITY ONLY OPENING AND COST RESOLUTION CANDIDATE ASSERTIONS PASSED';
select 'RW OPENING ACCOUNTING EVIDENCE / EXACT MINOR UNITS / NO FALSE GL CLOSURE PASSED';

\ir rw-customer-portal-pending-cost-assertions.sql
\ir rw-opening-gl-reconciliation-assertions.sql
