-- REVIEW CANDIDATE ONLY: read-only cashier catalog and line quote.
-- Depends on pos118-menu-line-schema-candidate.sql; no live install or sale authorization.
begin;
create function public.pos118_cashier_menu_catalog_v1(p_session_id uuid,p_product_id uuid,p_order_type text,p_price_kind text)
returns jsonb language plpgsql stable security invoker set search_path=pg_catalog,public,app
as $fn$
declare
 e record; pol record; pd record; v_base_baht numeric; v_base bigint; v_choices jsonb;
begin
 if p_order_type is null or p_order_type not in ('dine_in','takeaway')
 or p_price_kind is null or p_price_kind not in ('regular','special') then
   raise exception 'POS118_LINE_INPUT_INVALID';
 end if;
 select * into e from app.pos118_menu_scope_v1(p_session_id,p_product_id,false);
 if not found or not exists(select 1 from public.shifts sh where sh.id=e.shift_id and sh.tenant_id=e.tenant_id
   and sh.branch_id=e.branch_id and sh.status='open' and sh.device_code='POS-118') then
   raise exception 'POS118_LINE_SCOPE_DENIED' using errcode='42501';
 end if;
 select q.* into pol from public.pos118_menu_choice_policies q
 where q.tenant_id=e.tenant_id and q.branch_id=e.branch_id and q.product_id=e.product_id;
 if not found then
   return jsonb_build_object('product_id',e.product_id,'order_type',p_order_type,'price_kind',p_price_kind,
     'selection_mode',null,'policy_revision',0,'base_satang',null,'choices','[]'::jsonb);
 end if;
 if not app.pos118_menu_choice_ids_valid_v1(e.tenant_id,e.branch_id,e.product_id,pol.choice_ingredient_ids) then
   raise exception 'POS118_MENU_POLICY_STALE';
 end if;
 select p.price,p.metadata into pd from public.products p where p.id=e.product_id and p.tenant_id=e.tenant_id and p.branch_id=e.branch_id;
 if p_price_kind='special' then
   if jsonb_typeof(pd.metadata->'special_price') is distinct from 'number' then raise exception 'POS118_SPECIAL_PRICE_MISSING'; end if;
   v_base_baht:=(pd.metadata->>'special_price')::numeric;
 else v_base_baht:=pd.price; end if;
 if v_base_baht is null or not (v_base_baht between 0 and 9999999999.99) then raise exception 'POS118_BASE_PRICE_INVALID'; end if;
 v_base:=(round(v_base_baht,2)*100)::bigint;
 select coalesce(jsonb_agg(jsonb_build_object('ingredient_id',i.id,'name',i.name,'price_satang',q.price_satang)
   order by i.name,i.id),'[]'::jsonb) into v_choices
 from public.ingredients i left join public.pos118_custom_ingredient_prices q
 on q.ingredient_id=i.id and q.tenant_id=i.tenant_id and q.branch_id=i.branch_id
 where pol.selection_mode<>'none' and i.tenant_id=e.tenant_id and i.branch_id=e.branch_id
 and i.id=any(pol.choice_ingredient_ids)
 and exists(select 1 from public.recipes r where r.tenant_id=e.tenant_id and r.branch_id=e.branch_id
   and r.product_id=e.product_id and r.ingredient_id=i.id and (not coalesce(r.applies_when_takeaway_only,false) or p_order_type='takeaway'));
 if pol.selection_mode='required' and jsonb_array_length(v_choices)=0 then raise exception 'POS118_SELECTION_MODE_INVALID'; end if;
 return jsonb_build_object('product_id',e.product_id,'order_type',p_order_type,'price_kind',p_price_kind,
   'selection_mode',pol.selection_mode,'policy_revision',pol.revision,'base_satang',v_base,'choices',v_choices);
end;
$fn$;
revoke all on function public.pos118_cashier_menu_catalog_v1(uuid,uuid,text,text) from public,anon,authenticated,service_role;
grant execute on function public.pos118_cashier_menu_catalog_v1(uuid,uuid,text,text) to service_role;

-- Recompute prices and requirements; expected price is only a conflict check.
-- Call again in the future atomic checkout transaction, with row-version/lock validation.
create function public.pos118_cashier_line_quote_v1(p_session_id uuid,p_product_id uuid,p_order_type text,p_price_kind text,
 p_line_quantity integer,p_choices jsonb,p_expected_unit_satang bigint,p_policy_revision bigint)
returns jsonb language sql stable security invoker set search_path=pg_catalog,public,app
as $fn$
 select app.pos118_menu_line_plan_v1(p_session_id,p_product_id,p_order_type,p_price_kind,p_line_quantity,
   p_choices,p_expected_unit_satang,p_policy_revision);
$fn$;
revoke all on function public.pos118_cashier_line_quote_v1(uuid,uuid,text,text,integer,jsonb,bigint,bigint) from public,anon,authenticated,service_role;
grant execute on function public.pos118_cashier_line_quote_v1(uuid,uuid,text,text,integer,jsonb,bigint,bigint) to service_role;
commit;
