\set ON_ERROR_STOP on
alter table public.products add column if not exists category text;
\ir ../../supabase/proposals/optical-linked-specification-atomic-v1.sql
grant select on public.user_branch_roles,public.users_profiles,public.branches,public.tenant_subscription_contracts,public.subscription_packages,public.tenant_pos_menu_policies,public.tenant_feature_subscriptions,public.recipes,public.orders,public.order_items,public.optical_pos_sale_stock_ledger,public.optical_stock_adjustments,public.optical_stock_reservations,public.payments to service_role;
grant select,update on public.products to service_role;
grant select,insert on public.audit_logs to service_role;
-- Independent SKU with receipt and full issue, no sale/work-order history.
insert into public.products(id,tenant_id,branch_id,sku,name,price,stock_deduction_mode,sell_unit,metadata)
select '00000000-0000-4000-8000-000000000299',tenant_id,branch_id,'QA-UNIT-HISTORY','QA unit history',price,stock_deduction_mode,sell_unit,metadata
from public.products where id='00000000-0000-4000-8000-000000000201';
select set_config('request.jwt.claim.role','service_role',false);
set role service_role;
do $$
declare
 t uuid:='00000000-0000-4000-8000-000000000001';b uuid:='00000000-0000-4000-8000-000000000011';a uuid:='00000000-0000-4000-8000-000000000101';p uuid:='00000000-0000-4000-8000-000000000201';
 manual uuid:='00000000-0000-4000-8000-000000000299';
 pt timestamptz;bt timestamptz;qty integer;u text;fields jsonb;
begin
 if current_user<>'service_role' then raise exception 'wrong role';end if;
 select updated_at,sell_unit into pt,u from public.products where id=p;
 select updated_at,on_hand into bt,qty from public.optical_stock_bins where product_id=p;
 fields:=jsonb_build_object('unit',u,'brand','Corrected','model','Model A','color','black','frame_size','52','lens_name','','lens_index','','lens_sph',null,'lens_cyl',null,'lens_axis',null);
 if has_function_privilege('authenticated','public.optical_edit_linked_specification_v1(uuid,uuid,uuid,uuid,timestamptz,timestamptz,jsonb,text)','EXECUTE') then raise exception 'unsafe grants';end if;
 begin
  perform public.optical_edit_linked_specification_v1(t,b,a,p,pt,bt,fields||'{"unit":"pair"}'::jsonb,'unit correction');
  raise exception 'unsafe unit allowed';
 exception when others then if sqlerrm<>'OPTICAL_SPEC_UNIT_HISTORY' then raise;end if;end;
 perform public.optical_adjust_stock_tx(t,b,a,'QA-UNIT-HISTORY',1,'manual receipt','00000000-0000-4000-8000-000000009901','pos');
 perform public.optical_adjust_stock_tx(t,b,a,'QA-UNIT-HISTORY',-1,'manual full issue','00000000-0000-4000-8000-000000009902','pos');
 begin
  perform public.optical_edit_linked_specification_v1(t,b,a,manual,(select updated_at from public.products where id=manual),(select updated_at from public.optical_stock_bins where product_id=manual),fields||'{"unit":"pair"}'::jsonb,'unit correction');
  raise exception 'manual history unit change allowed';
 exception when others then if sqlerrm<>'OPTICAL_SPEC_UNIT_HISTORY' then raise;end if;end;
 if not public.optical_edit_linked_specification_v1(t,b,a,p,pt,bt,fields,'spec correction') then raise exception 'edit failed';end if;
 if (select metadata->>'optical_brand' from public.products where id=p)<>'Corrected' or (select brand from public.optical_stock_bins where product_id=p)<>'Corrected' or
 (select on_hand from public.optical_stock_bins where product_id=p)<>qty or (select count(*) from public.payments)<>1 or
 (select count(*) from public.audit_logs where action='optical_linked_specification_edited')<>1 then raise exception 'spec invariant failed';end if;
 begin
  perform public.optical_edit_linked_specification_v1(t,b,a,p,pt,bt,fields,'stale correction');
  raise exception 'stale edit allowed';
 exception when others then if sqlerrm<>'OPTICAL_PRICE_CONFLICT' then raise;end if;end;
 -- Historical sale SKU cannot be reclassified.
 begin
  perform public.optical_edit_linked_specification_v1(t,b,a,p,(select updated_at from public.products where id=p),(select updated_at from public.optical_stock_bins where product_id=p),fields||'{"kind":"lens","lens_name":"QA lens"}'::jsonb,'wrong historical type');
  raise exception 'historical type correction accepted';
 exception when others then if sqlerrm<>'OPTICAL_SPEC_TYPE_HISTORY' then raise;end if;end;
 perform public.optical_adjust_stock_tx(t,b,a,'QA-UNIT-HISTORY',2,'manual receipt again','00000000-0000-4000-8000-000000009903','pos');
 if not public.optical_edit_linked_specification_v1(t,b,a,manual,(select updated_at from public.products where id=manual),(select updated_at from public.optical_stock_bins where product_id=manual),fields||'{"kind":"lens","lens_name":"QA lens","lens_sph":-0.75}'::jsonb,'correct wrong catalog type') then raise exception 'type correction failed';end if;
 if (select metadata->>'optical_kind' from public.products where id=manual) is distinct from 'lens' or (select category from public.products where id=manual) is distinct from 'เลนส์' or (select kind from public.optical_stock_bins where product_id=manual) is distinct from 'lens' or (select on_hand from public.optical_stock_bins where product_id=manual) is distinct from 2 or (select count(*) from public.optical_stock_adjustments where product_id=manual)<>3 then raise exception 'type correction invariant';end if;
end $$;
reset role;
select 'optical_linked_specification_scratch_passed' as result;
