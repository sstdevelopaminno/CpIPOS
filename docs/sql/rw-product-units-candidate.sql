-- SOURCE CANDIDATE ONLY. Install only after isolated PostgreSQL and privilege review.
-- No changes to inventory amounts, stock mappings, or legacy RPC signatures.
-- Run inside a single transaction (CI fixture rolls back).
set local lock_timeout='3s';
create table public.rw_product_units_v1 (
 tenant_id uuid not null references public.tenants(id),
 branch_id uuid not null references public.branches(id),
 name text not null check(length(btrim(name)) between 1 and 40 and name=btrim(name) and name !~ '[[:cntrl:]]' and name !~ '^[=+@-]'),
 created_by uuid not null,
 created_at timestamptz not null default clock_timestamp(),
 primary key(tenant_id,branch_id,name)
);
alter table public.rw_product_units_v1 enable row level security;
revoke all on public.rw_product_units_v1 from public,anon,authenticated,service_role;
grant select,insert,update,delete on public.rw_product_units_v1 to service_role;

create function public.rw_product_unit_allowed_v1(t uuid,b uuid,n text) returns boolean language sql stable security invoker set search_path=pg_catalog,public as $u$
 select coalesce(n=any(array['ชิ้น','ลัง','กล่อง','แพ็ค','ถุง','ขวด','ชุด']),false) or exists(select 1 from public.rw_product_units_v1 where tenant_id=t and branch_id=b and name=n);
$u$;

create function public.rw_product_units_manage_v1(t uuid,b uuid,a uuid,op text,old_name text,new_name text)
returns jsonb language plpgsql security invoker set search_path=pg_catalog,public as $u$
declare defaults text[]:=array['ชิ้น','ลัง','กล่อง','แพ็ค','ถุง','ขวด','ชุด'];
begin
 if current_user<>'service_role' then raise exception 'RW_FORBIDDEN';end if;
 perform public.rw_require_live_actor_v1(t,b,a,false);
 if not exists(select 1 from public.rw_live_branch_release where tenant_id=t and branch_id=b and stage='readiness' and catalog_enabled) then raise exception 'RW_CATALOG_NOT_ENABLED';end if;
 if op not in ('list','create','rename','delete') or op is null then raise exception 'RW_INVALID_UNIT';end if;
 if op<>'list' then
  perform pg_advisory_xact_lock(hashtextextended('rw_catalog:'||t::text||':'||b::text,0));
  if op in ('create','rename') then
   if new_name is null or length(new_name) not between 1 and 40 or new_name<>btrim(new_name) or new_name ~ '[[:cntrl:]]' or new_name ~ '^[=+@-]' then raise exception 'RW_INVALID_UNIT';end if;
   if public.rw_product_unit_allowed_v1(t,b,new_name) then raise exception 'RW_UNIT_DUPLICATE';end if;
  end if;
  if op in ('rename','delete') then
   if old_name=any(defaults) then raise exception 'RW_UNIT_BUILTIN';end if;
   if not exists(select 1 from public.rw_product_units_v1 where tenant_id=t and branch_id=b and name=old_name) then raise exception 'RW_UNIT_UNKNOWN';end if;
   if exists(select 1 from public.products where tenant_id=t and branch_id=b and sell_unit=old_name) then raise exception 'RW_UNIT_IN_USE';end if;
  end if;
  if op='create' then
   if (select count(*) from public.rw_product_units_v1 where tenant_id=t and branch_id=b)>=100 then raise exception 'RW_INVALID_UNIT';end if;
   insert into public.rw_product_units_v1(tenant_id,branch_id,name,created_by) values(t,b,new_name,a);
  elsif op='rename' then update public.rw_product_units_v1 set name=new_name where tenant_id=t and branch_id=b and name=old_name;
  elsif op='delete' then delete from public.rw_product_units_v1 where tenant_id=t and branch_id=b and name=old_name;
  end if;
 end if;
 return to_jsonb(defaults||coalesce((select array_agg(name order by name) from public.rw_product_units_v1 where tenant_id=t and branch_id=b),array[]::text[]));
end $u$;

create function public.rw_catalog_save_with_unit_v1(p_tenant uuid,p_branch uuid,p_actor uuid,p_product uuid,p_expected_updated_at timestamptz,p_sku text,p_name text,p_category text,p_store_price numeric,p_online_price numeric,p_special_price numeric,p_wholesale_price numeric,p_recommended boolean,p_unit text)
returns jsonb language plpgsql security invoker set search_path=pg_catalog,public as $u$
declare result jsonb; v_id uuid;
begin
 if current_user<>'service_role' then raise exception 'RW_FORBIDDEN';end if;
 perform public.rw_require_live_actor_v1(p_tenant,p_branch,p_actor,false);
 perform pg_advisory_xact_lock(hashtextextended('rw_catalog:'||p_tenant::text||':'||p_branch::text,0));
 if p_unit is null or not public.rw_product_unit_allowed_v1(p_tenant,p_branch,p_unit) then raise exception 'RW_UNIT_UNKNOWN';end if;
 result:=public.rw_catalog_save_v1(p_tenant,p_branch,p_actor,p_product,p_expected_updated_at,p_sku,p_name,p_category,p_store_price,p_online_price,p_special_price,p_wholesale_price,p_recommended);
 v_id:=(result->>'id')::uuid;
 update public.products set sell_unit=p_unit,updated_at=now() where id=v_id and tenant_id=p_tenant and branch_id=p_branch;
 if not found then raise exception 'RW_INVALID_CATALOG';end if;
 return (select jsonb_build_object('id',id,'sku',sku,'updated_at',updated_at,'sell_unit',sell_unit) from public.products where id=v_id and tenant_id=p_tenant and branch_id=p_branch);
end $u$;

create function public.rw_bulk_catalog_save_with_unit_v1(p_tenant uuid,p_branch uuid,p_actor uuid,p_rows jsonb)
returns jsonb language plpgsql security invoker set search_path=pg_catalog,public as $bulk$
declare v_row jsonb; v_result jsonb:='[]'::jsonb; v_index integer:=0; v_message text;
begin
 if current_user<>'service_role' then raise exception 'RW_FORBIDDEN';end if;
 if p_rows is null or jsonb_typeof(p_rows)<>'array' then raise exception 'RW_INVALID_CATALOG';end if;
 if jsonb_array_length(p_rows) not between 1 and 50 then raise exception 'RW_INVALID_CATALOG';end if;
 perform public.rw_require_live_actor_v1(p_tenant,p_branch,p_actor,false);
 perform pg_advisory_xact_lock(hashtextextended('rw_catalog:'||p_tenant::text||':'||p_branch::text,0));
 for v_row in select value from jsonb_array_elements(p_rows) loop
  v_index:=v_index+1;
  begin
   if jsonb_typeof(v_row)<>'object' then raise exception 'RW_INVALID_CATALOG';end if;
   if not (v_row ?& array['sku','name','category','storePrice','onlinePrice','specialPrice','wholesalePrice','recommended']) or (select count(*) from jsonb_object_keys(v_row-'sellUnit'))<>8 or (v_row?'sellUnit' and jsonb_typeof(v_row->'sellUnit')<>'string') then raise exception 'RW_INVALID_CATALOG';end if;
   if jsonb_typeof(v_row->'sku')<>'string' or jsonb_typeof(v_row->'name')<>'string' or jsonb_typeof(v_row->'category')<>'string' or jsonb_typeof(v_row->'storePrice')<>'number' or jsonb_typeof(v_row->'recommended')<>'boolean' or jsonb_typeof(v_row->'onlinePrice') not in ('number','null') or jsonb_typeof(v_row->'specialPrice') not in ('number','null') or jsonb_typeof(v_row->'wholesalePrice') not in ('number','null') then raise exception 'RW_INVALID_CATALOG';end if;
   v_result:=v_result||jsonb_build_array(public.rw_catalog_save_with_unit_v1(p_tenant,p_branch,p_actor,null,null,v_row->>'sku',v_row->>'name',v_row->>'category',(v_row->>'storePrice')::numeric,(v_row->>'onlinePrice')::numeric,(v_row->>'specialPrice')::numeric,(v_row->>'wholesalePrice')::numeric,(v_row->>'recommended')::boolean,coalesce(v_row->>'sellUnit','ชิ้น')));
  exception when others then
   v_message:=sqlerrm;
   if sqlstate='23505' then v_message:='RW_DUPLICATE_SKU';end if;
   if v_message not in ('RW_FORBIDDEN','FORBIDDEN_PROCUREMENT','RW_THB_REQUIRED','RW_CATALOG_NOT_ENABLED','RW_INVALID_CATALOG','RW_UNIT_UNKNOWN','RW_DUPLICATE_SKU','RW_DUPLICATE_NAME','RW_LIFECYCLE_NOT_ELIGIBLE') then v_message:='RW_CATALOG_UNAVAILABLE';end if;
   raise exception using message=v_message,detail=v_index::text;
  end;
 end loop;
 return v_result;
end $bulk$;

create function public.rw_catalog_batch_import_with_unit_v1(t uuid,b uuid,a uuid,n text,rows jsonb)
returns jsonb language plpgsql security invoker set search_path=pg_catalog,public as $import$
declare v public.rw_catalog_batches_v1%rowtype; result jsonb; ids uuid[];
begin
 perform public.rw_catalog_batch_scope_v1(t,b,a);
 if n is null or n !~ '^RWB-[0-9]{12}$' or rows is null or jsonb_typeof(rows)<>'array' or jsonb_array_length(rows) not between 1 and 50 then raise exception 'RW_BATCH_INVALID';end if;
 select * into v from public.rw_catalog_batches_v1 where tenant_id=t and branch_id=b and batch_no=n for update;
 if not found or v.kind<>'template' then raise exception 'RW_BATCH_SCOPE';end if;
 -- Only issuer can commit/replay the template; another owner can look it up.
 if v.created_by<>a then raise exception 'RW_BATCH_SCOPE';end if;
 if v.import_result is not null then
  if v.import_rows is distinct from rows then raise exception 'RW_BATCH_CONFLICT';end if;
  return jsonb_build_object('batchNo',n,'products',v.import_result);
 end if;
 result:=public.rw_bulk_catalog_save_with_unit_v1(t,b,a,rows);
 select array_agg((x.value->>'id')::uuid order by x.ordinality) into ids from jsonb_array_elements(result) with ordinality x(value,ordinality);
 if cardinality(ids) is distinct from jsonb_array_length(rows) or array_position(ids,null) is not null then raise exception 'RW_BATCH_RESULT';end if;
 update public.rw_catalog_batches_v1 set product_ids=ids,import_rows=rows,import_result=result,imported_at=clock_timestamp() where id=v.id;
 return jsonb_build_object('batchNo',n,'products',result);
end $import$;


revoke all on function public.rw_product_unit_allowed_v1(uuid,uuid,text),public.rw_product_units_manage_v1(uuid,uuid,uuid,text,text,text),public.rw_catalog_save_with_unit_v1(uuid,uuid,uuid,uuid,timestamptz,text,text,text,numeric,numeric,numeric,numeric,boolean,text),public.rw_bulk_catalog_save_with_unit_v1(uuid,uuid,uuid,jsonb),public.rw_catalog_batch_import_with_unit_v1(uuid,uuid,uuid,text,jsonb) from public,anon,authenticated,service_role;
grant execute on function public.rw_product_unit_allowed_v1(uuid,uuid,text),public.rw_product_units_manage_v1(uuid,uuid,uuid,text,text,text),public.rw_catalog_save_with_unit_v1(uuid,uuid,uuid,uuid,timestamptz,text,text,text,numeric,numeric,numeric,numeric,boolean,text),public.rw_bulk_catalog_save_with_unit_v1(uuid,uuid,uuid,jsonb),public.rw_catalog_batch_import_with_unit_v1(uuid,uuid,uuid,text,jsonb) to service_role;

-- Atomic tracked opening import: session-authorized owner/manager only.
-- Never claim a PIN verification; the existing stock writer records the exact movement.
create function public.rw_catalog_batch_import_opening_v1(t uuid,b uuid,a uuid,n text,rows jsonb)
returns jsonb language plpgsql security invoker set search_path=pg_catalog,public as $open$
declare v public.rw_catalog_batches_v1%rowtype; result jsonb; ids uuid[]; x jsonb; i integer:=0; q numeric; c numeric; movement jsonb; catalog_rows jsonb;
begin
 if current_user<>'service_role' then raise exception 'RW_FORBIDDEN';end if;
 perform public.rw_catalog_batch_scope_v1(t,b,a);
 perform public.rw_require_live_actor_v1(t,b,a,false);
 if not exists(select 1 from public.rw_live_branch_release where tenant_id=t and branch_id=b and stage='readiness' and catalog_enabled and branch_stock_adjustment_enabled) then raise exception 'RW_BRANCH_STOCK_NOT_ENABLED';end if;
 if n is null or n !~ '^RWB-[0-9]{12}$' or rows is null or jsonb_typeof(rows)<>'array' or jsonb_array_length(rows) not between 1 and 50 then raise exception 'RW_BATCH_INVALID';end if;
 select * into v from public.rw_catalog_batches_v1 where tenant_id=t and branch_id=b and batch_no=n for update;
 if not found or v.kind<>'template' or v.created_by<>a then raise exception 'RW_BATCH_SCOPE';end if;
 if v.import_result is not null then
  if v.import_rows is distinct from rows then raise exception 'RW_BATCH_CONFLICT';end if;
  return jsonb_build_object('batchNo',n,'products',v.import_result);
 end if;
 if not exists(select 1 from jsonb_array_elements(rows) e where e.value?'openingQuantity') then raise exception 'RW_INVALID_OPENING_STOCK';end if;
 for x in select value from jsonb_array_elements(rows) loop
  i:=i+1;
  if jsonb_typeof(x)<>'object' then raise exception using message='RW_INVALID_OPENING_STOCK',detail=i::text;end if;
  if x?'openingQuantity' or x?'openingUnitCost' then
   if jsonb_typeof(x->'openingQuantity') is distinct from 'number' or jsonb_typeof(x->'openingUnitCost') is distinct from 'number' or jsonb_typeof(x->'sellUnit') is distinct from 'string' then raise exception using message='RW_INVALID_OPENING_STOCK',detail=i::text;end if;
   q:=(x->>'openingQuantity')::numeric;c:=(x->>'openingUnitCost')::numeric;
   if q<1 or q>999999999 or q<>trunc(q) or c<=0 or c>9999999999.99 or c<>round(c,2) then raise exception using message='RW_INVALID_OPENING_STOCK',detail=i::text;end if;
  end if;
 end loop;
 select jsonb_agg(e.value-'openingQuantity'-'openingUnitCost' order by e.ordinality) into catalog_rows from jsonb_array_elements(rows) with ordinality e(value,ordinality);
 result:=public.rw_bulk_catalog_save_with_unit_v1(t,b,a,catalog_rows);
 select array_agg((e.value->>'id')::uuid order by e.ordinality) into ids from jsonb_array_elements(result) with ordinality e(value,ordinality);
 if cardinality(ids) is distinct from jsonb_array_length(rows) or array_position(ids,null) is not null then raise exception 'RW_BATCH_RESULT';end if;
 i:=0;
 for x in select value from jsonb_array_elements(rows) loop
  i:=i+1;
  if x?'openingQuantity' then
   movement:=public.rw_live_branch_stock_adjust_v1(t,b,ids[i],a,gen_random_uuid(),a,'opening_balance',(x->>'openingQuantity')::integer,(x->>'openingUnitCost')::numeric,'SESSION_AUTHORIZED_CSV_OPENING_BALANCE','catalog-template:'||n||':row:'||i::text);
   result:=jsonb_set(result,array[(i-1)::text,'openingMovement'],movement,true);
  end if;
 end loop;
 update public.rw_catalog_batches_v1 set product_ids=ids,import_rows=rows,import_result=result,imported_at=clock_timestamp() where id=v.id;
 return jsonb_build_object('batchNo',n,'products',result);
end $open$;
revoke all on function public.rw_catalog_batch_import_opening_v1(uuid,uuid,uuid,text,jsonb) from public,anon,authenticated,service_role;
grant execute on function public.rw_catalog_batch_import_opening_v1(uuid,uuid,uuid,text,jsonb) to service_role;
