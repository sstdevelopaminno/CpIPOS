-- Candidate only. Depends on reviewed optical_edit_linked_price_v1.
-- Correct descriptive data and explicitly reclassify unsold/unreserved SKUs; never convert quantities.
create or replace function public.optical_edit_linked_specification_v1(
 p_tenant_id uuid,p_branch_id uuid,p_actor uuid,p_product_id uuid,
 p_expected_product_at timestamptz,p_expected_bin_at timestamptz,
 p_fields jsonb,p_reason text
) returns boolean
language plpgsql security invoker set search_path=pg_catalog,public set lock_timeout='5s'
as $$
declare
 v_product public.products%rowtype; v_bin public.optical_stock_bins%rowtype;
 v_unit text;v_sell_unit text;v_role text;v_now timestamptz;
 v_sph numeric;v_cyl numeric;v_axis numeric;v_key text;v_meta jsonb;v_kind text;v_category text;
 v_reason text:=btrim(p_reason);
begin
 if p_fields is null or jsonb_typeof(p_fields)<>'object' or v_reason is null or char_length(v_reason) not between 3 and 300 then
  raise exception 'OPTICAL_SPEC_INVALID';end if;
 if not (p_fields ?& array['unit','brand','model','color','frame_size','lens_name','lens_index','lens_sph','lens_cyl','lens_axis'])
 or exists(select 1 from jsonb_object_keys(p_fields) k where k not in ('unit','brand','model','color','frame_size','lens_name','lens_index','lens_sph','lens_cyl','lens_axis','kind')) then
  raise exception 'OPTICAL_SPEC_INVALID';end if;
 foreach v_key in array array['unit','brand','model','color','frame_size','lens_name','lens_index'] loop
  if jsonb_typeof(p_fields->v_key)<>'string' or char_length(p_fields->>v_key)>(case v_key when 'unit' then 30 when 'color' then 80 when 'frame_size' then 60 when 'lens_index' then 40 else 120 end) then
   raise exception 'OPTICAL_SPEC_INVALID';end if;
 end loop;
 foreach v_key in array array['lens_sph','lens_cyl','lens_axis'] loop
  if jsonb_typeof(p_fields->v_key) not in ('number','null') then raise exception 'OPTICAL_SPEC_INVALID';end if;
 end loop;
 v_sph:=(p_fields->>'lens_sph')::numeric;v_cyl:=(p_fields->>'lens_cyl')::numeric;v_axis:=(p_fields->>'lens_axis')::numeric;
 if v_sph not between -30 and 30 or v_cyl not between -15 and 15 or v_axis not between 0 and 180
 or v_sph<>round(v_sph,2) or v_cyl<>round(v_cyl,2) or v_axis<>trunc(v_axis) then raise exception 'OPTICAL_SPEC_INVALID';end if;
 v_sell_unit:=btrim(p_fields->>'unit');
 v_unit:=case lower(v_sell_unit) when 'ชิ้น' then 'piece' when 'piece' then 'piece' when 'คู่' then 'pair' when 'pair' then 'pair' when 'ชุด' then 'set' when 'set' then 'set' else null end;
 if v_unit is null then raise exception 'OPTICAL_SPEC_INVALID';end if;
 select * into v_product from public.products where id=p_product_id and tenant_id=p_tenant_id and branch_id=p_branch_id for update;
 if not found then raise exception 'OPTICAL_SPEC_CONFLICT';end if;
 -- Reuse the price RPC's role/feature/contract/version/reservation/pending bill gates.
 -- Same price is a no-op and retains product -> bin locks through this transaction.
 perform public.optical_edit_linked_price_v1(p_tenant_id,p_branch_id,p_actor,p_product_id,p_expected_product_at,p_expected_bin_at,v_product.price,v_reason);
 select * into v_bin from public.optical_stock_bins where product_id=p_product_id and tenant_id=p_tenant_id and branch_id=p_branch_id for update;
 if not found then raise exception 'OPTICAL_SPEC_CONFLICT';end if;
 if p_fields ? 'kind' and (jsonb_typeof(p_fields->'kind')<>'string' or p_fields->>'kind' not in ('frame','lens','accessory')) then raise exception 'OPTICAL_SPEC_INVALID';end if;
 v_kind:=coalesce(p_fields->>'kind',v_bin.kind);
 v_category:=case v_kind when 'frame' then 'กรอบแว่น' when 'lens' then 'เลนส์' else 'อุปกรณ์เสริม' end;
 -- Reclassification retains original quantity, unit and manual movement history.
 if v_kind<>v_bin.kind and (v_unit<>v_bin.unit
 or exists(select 1 from public.order_items i where i.tenant_id=p_tenant_id and i.branch_id=p_branch_id and i.product_id=p_product_id)
 or exists(select 1 from public.optical_work_order_lines l where l.tenant_id=p_tenant_id and l.branch_id=p_branch_id and (l.product_id=p_product_id or l.stock_bin_id=v_bin.id))
 or exists(select 1 from public.optical_stock_reservations r where r.tenant_id=p_tenant_id and r.branch_id=p_branch_id and r.stock_bin_id=v_bin.id)
 or exists(select 1 from public.optical_pos_sale_stock_ledger l where l.tenant_id=p_tenant_id and l.branch_id=p_branch_id and l.product_id=p_product_id))
 then raise exception 'OPTICAL_SPEC_TYPE_HISTORY';end if;
 if v_kind='lens' and v_kind<>v_bin.kind and btrim(p_fields->>'lens_name')='' then raise exception 'OPTICAL_SPEC_INVALID';end if;
 if v_kind<>'lens' and (v_sph is not null or v_cyl is not null or v_axis is not null or p_fields->>'lens_name'<>'' or p_fields->>'lens_index'<>'') then raise exception 'OPTICAL_SPEC_INVALID';end if;
 if v_unit<>v_bin.unit and (v_bin.on_hand<>0
 or exists(select 1 from public.order_items i where i.tenant_id=p_tenant_id and i.branch_id=p_branch_id and i.product_id=p_product_id)
 or exists(select 1 from public.optical_work_order_lines l where l.tenant_id=p_tenant_id and l.branch_id=p_branch_id and l.product_id=p_product_id)
 or exists(select 1 from public.optical_stock_adjustments m where m.tenant_id=p_tenant_id and m.branch_id=p_branch_id and m.product_id=p_product_id)
 or exists(select 1 from public.optical_pos_sale_stock_ledger l where l.tenant_id=p_tenant_id and l.branch_id=p_branch_id and l.product_id=p_product_id))
 then raise exception 'OPTICAL_SPEC_UNIT_HISTORY';end if;
 select r.role::text into v_role from public.user_branch_roles r where r.tenant_id=p_tenant_id and r.branch_id=p_branch_id and r.user_id=p_actor and r.role::text in ('owner','manager') limit 1;
 if v_role is null then raise exception 'OPTICAL_SPEC_FORBIDDEN';end if;
 v_meta:=coalesce(v_product.metadata,'{}'::jsonb)||jsonb_build_object(
 'optical_kind',v_kind,'optical_brand',p_fields->>'brand','optical_model',case when v_kind='lens' then p_fields->>'lens_name' else p_fields->>'model' end,'optical_color',p_fields->>'color',
 'optical_frame_size',p_fields->>'frame_size','optical_lens_name',p_fields->>'lens_name','optical_lens_index',p_fields->>'lens_index',
 'optical_lens_sph',v_sph,'optical_lens_cyl',v_cyl,'optical_lens_axis',v_axis);
 v_now:=clock_timestamp();
 update public.products set category=case when v_kind<>v_bin.kind then v_category else category end,sell_unit=v_sell_unit,metadata=v_meta,updated_at=v_now where id=p_product_id and tenant_id=p_tenant_id and branch_id=p_branch_id;
 update public.optical_stock_bins set kind=v_kind,unit=v_unit,brand=p_fields->>'brand',model=case when v_kind='lens' then p_fields->>'lens_name' else p_fields->>'model' end,
 color=p_fields->>'color',frame_size=p_fields->>'frame_size',lens_type=case when v_kind='lens' then p_fields->>'lens_name' else null end,
 lens_index=nullif(p_fields->>'lens_index',''),lens_sph=v_sph,lens_cyl=v_cyl,updated_at=v_now where id=v_bin.id and tenant_id=p_tenant_id and branch_id=p_branch_id;
 insert into public.audit_logs(tenant_id,branch_id,actor_user_id,actor_role,action,target_table,target_id,metadata)
 values(p_tenant_id,p_branch_id,p_actor,v_role,'optical_linked_specification_edited','products',p_product_id,
 jsonb_build_object('stock_bin_id',v_bin.id,'before_kind',v_bin.kind,'after_kind',v_kind,'unchanged_on_hand',v_bin.on_hand,'before_unit',v_bin.unit,'before_specification',jsonb_build_object('brand',v_bin.brand,'model',v_bin.model,'color',v_bin.color,'frame_size',v_bin.frame_size,'lens_type',v_bin.lens_type,'lens_index',v_bin.lens_index,'lens_sph',v_bin.lens_sph,'lens_cyl',v_bin.lens_cyl,'lens_axis',v_product.metadata->'optical_lens_axis'),'after',p_fields,'reason',v_reason));
 return true;
end;
$$;
revoke all on function public.optical_edit_linked_specification_v1(uuid,uuid,uuid,uuid,timestamptz,timestamptz,jsonb,text) from public,anon,authenticated;
grant execute on function public.optical_edit_linked_specification_v1(uuid,uuid,uuid,uuid,timestamptz,timestamptz,jsonb,text) to service_role;
