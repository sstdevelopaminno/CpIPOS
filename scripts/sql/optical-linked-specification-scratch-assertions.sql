\set ON_ERROR_STOP on
\ir ../../supabase/proposals/optical-linked-specification-atomic-v1.sql
grant select on public.user_branch_roles,public.users_profiles,public.branches,public.tenant_subscription_contracts,public.subscription_packages,public.tenant_pos_menu_policies,public.tenant_feature_subscriptions,public.recipes,public.orders,public.order_items,public.optical_pos_sale_stock_ledger,public.payments to service_role;
grant select,update on public.products to service_role;
grant select,insert on public.audit_logs to service_role;
set role service_role;
do $$
declare
 t uuid:='00000000-0000-4000-8000-000000000001';b uuid:='00000000-0000-4000-8000-000000000011';a uuid:='00000000-0000-4000-8000-000000000101';p uuid:='00000000-0000-4000-8000-000000000201';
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
 if not public.optical_edit_linked_specification_v1(t,b,a,p,pt,bt,fields,'spec correction') then raise exception 'edit failed';end if;
 if (select metadata->>'optical_brand' from public.products where id=p)<>'Corrected' or (select brand from public.optical_stock_bins where product_id=p)<>'Corrected' or
 (select on_hand from public.optical_stock_bins where product_id=p)<>qty or (select count(*) from public.payments)<>1 or
 (select count(*) from public.audit_logs where action='optical_linked_specification_edited')<>1 then raise exception 'spec invariant failed';end if;
 begin
  perform public.optical_edit_linked_specification_v1(t,b,a,p,pt,bt,fields,'stale correction');
  raise exception 'stale edit allowed';
 exception when others then if sqlerrm<>'OPTICAL_PRICE_CONFLICT' then raise;end if;end;
end $$;
reset role;
select 'optical_linked_specification_scratch_passed' as result;
