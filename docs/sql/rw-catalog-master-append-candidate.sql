-- Review-only candidate; disposable PostgreSQL fixture only until migration approval.
-- A master keeps its existing RWB barcode. Each submission has a durable request ID;
-- printed pages have no identity and do not limit cumulative rows.
-- Match the existing normalized duplicate predicates exactly; non-unique so
-- legacy duplicates are not rewritten and application validation is unchanged.
-- Production release must build and verify these indexes CONCURRENTLY separately.
create index if not exists rw_catalog_master_name_lookup_idx on public.products
 (tenant_id,branch_id,lower(btrim(name))) where is_active and deleted_at is null;
create index if not exists rw_catalog_master_sku_lookup_idx on public.products
 (tenant_id,branch_id,upper(sku));

create table public.rw_catalog_master_appends_v1(
 master_id bigint not null references public.rw_catalog_batches_v1(id),
 request_id uuid not null,
 actor_id uuid not null,
 first_no bigint not null check(first_no>0),
 last_no bigint not null check(last_no>=first_no and last_no-first_no<50),
 import_rows jsonb not null,
 import_result jsonb not null,
 created_at timestamptz not null default clock_timestamp(),
 primary key(master_id,request_id),
 unique(master_id,last_no),
 check(jsonb_typeof(import_rows)='array' and jsonb_array_length(import_rows)=last_no-first_no+1),
 check(jsonb_typeof(import_result)='array' and jsonb_array_length(import_result)=last_no-first_no+1)
);
alter table public.rw_catalog_master_appends_v1 enable row level security;
revoke all on public.rw_catalog_master_appends_v1 from public,anon,authenticated,service_role;
grant select,insert on public.rw_catalog_master_appends_v1 to service_role;

-- Serialize both old and new paths using the existing master row lock.
-- Legacy already-committed rows are immutable and retain their original replay semantics.
create function public.rw_catalog_master_legacy_fence_v1() returns trigger
language plpgsql security invoker set search_path=pg_catalog,public as $f$
begin
 if exists(select 1 from public.rw_catalog_master_appends_v1 where master_id=old.id) then
  raise exception 'RW_BATCH_CONFLICT';
 end if;
 return new;
end $f$;
revoke all on function public.rw_catalog_master_legacy_fence_v1() from public,anon,authenticated,service_role;
grant execute on function public.rw_catalog_master_legacy_fence_v1() to service_role;
create trigger rw_catalog_master_legacy_fence before update of product_ids,import_rows,import_result,imported_at
 on public.rw_catalog_batches_v1 for each row execute function public.rw_catalog_master_legacy_fence_v1();

create function public.rw_catalog_master_lookup_v1(t uuid,b uuid,a uuid,n text)
returns jsonb language plpgsql stable security invoker set search_path=pg_catalog,public as $lookup$
declare v public.rw_catalog_batches_v1%rowtype; total bigint;
begin
 perform public.rw_catalog_batch_scope_v1(t,b,a);
 if n is null or n !~ '^RWB-[0-9]{12}$' then raise exception 'RW_BATCH_INVALID';end if;
 select * into v from public.rw_catalog_batches_v1 where tenant_id=t and branch_id=b and batch_no=n;
 if not found then raise exception 'RW_BATCH_NOT_FOUND';end if;
 if v.kind<>'template' then raise exception 'RW_BATCH_SCOPE';end if;
 select coalesce(max(last_no),cardinality(v.product_ids)) into total from public.rw_catalog_master_appends_v1 where master_id=v.id;
 return jsonb_build_object('batchNo',n,'kind',v.kind,'createdAt',v.created_at,'totalRows',total);
end $lookup$;

create function public.rw_catalog_master_append_v1(t uuid,b uuid,a uuid,n text,r uuid,rows jsonb)
returns jsonb language plpgsql security invoker set search_path=pg_catalog,public as $append$
declare v public.rw_catalog_batches_v1%rowtype; prior public.rw_catalog_master_appends_v1%rowtype;
 result jsonb; ids uuid[]; x jsonb; i integer:=0; q numeric; c numeric; movement jsonb; catalog_rows jsonb;
 first_no bigint; last_no bigint; with_opening boolean; with_unit boolean;
begin
 perform public.rw_catalog_batch_scope_v1(t,b,a);
 if r is null or n is null or n !~ '^RWB-[0-9]{12}$' or rows is null or jsonb_typeof(rows)<>'array' or jsonb_array_length(rows) not between 1 and 50 then raise exception 'RW_BATCH_INVALID';end if;
 select * into v from public.rw_catalog_batches_v1 where tenant_id=t and branch_id=b and batch_no=n for update;
 if not found or v.kind<>'template' then raise exception 'RW_BATCH_SCOPE';end if;
 select * into prior from public.rw_catalog_master_appends_v1 where master_id=v.id and request_id=r;
 if found then
  if prior.actor_id<>a or prior.import_rows is distinct from rows then raise exception 'RW_BATCH_CONFLICT';end if;
  return jsonb_build_object('batchNo',n,'requestId',r,'firstNo',prior.first_no,'lastNo',prior.last_no,'products',prior.import_result);
 end if;
 select coalesce(max(j.last_no),cardinality(v.product_ids))+1 into first_no from public.rw_catalog_master_appends_v1 j where j.master_id=v.id;
 last_no:=first_no+jsonb_array_length(rows)-1;
 select exists(select 1 from jsonb_array_elements(rows) e where e.value?'openingQuantity' or e.value?'openingUnitCost'),
        exists(select 1 from jsonb_array_elements(rows) e where e.value?'sellUnit') into with_opening,with_unit;
 if with_opening then
  if not exists(select 1 from public.rw_live_branch_release where tenant_id=t and branch_id=b and stage='readiness' and catalog_enabled and branch_stock_adjustment_enabled) then raise exception 'RW_BRANCH_STOCK_NOT_ENABLED';end if;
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
 elsif with_unit then
  result:=public.rw_bulk_catalog_save_with_unit_v1(t,b,a,rows);
 else
  result:=public.rw_bulk_catalog_save_v1(t,b,a,rows);
 end if;
 select array_agg((e.value->>'id')::uuid order by e.ordinality) into ids from jsonb_array_elements(result) with ordinality e(value,ordinality);
 if cardinality(ids) is distinct from jsonb_array_length(rows) or array_position(ids,null) is not null then raise exception 'RW_BATCH_RESULT';end if;
 if with_opening then
 i:=0;
 for x in select value from jsonb_array_elements(rows) loop
  i:=i+1;
  if x?'openingQuantity' then
   movement:=public.rw_live_branch_stock_adjust_v1(t,b,ids[i],a,gen_random_uuid(),a,'opening_balance',(x->>'openingQuantity')::integer,(x->>'openingUnitCost')::numeric,'SESSION_AUTHORIZED_CSV_OPENING_BALANCE','catalog-master:'||n||':row:'||(first_no+i-1)::text);
   result:=jsonb_set(result,array[(i-1)::text,'openingMovement'],movement,true);
  end if;
 end loop;

 end if;
 insert into public.rw_catalog_master_appends_v1(master_id,request_id,actor_id,first_no,last_no,import_rows,import_result)
 values(v.id,r,a,first_no,last_no,rows,result);
 return jsonb_build_object('batchNo',n,'requestId',r,'firstNo',first_no,'lastNo',last_no,'products',result);
end $append$;
revoke all on function public.rw_catalog_master_lookup_v1(uuid,uuid,uuid,text),public.rw_catalog_master_append_v1(uuid,uuid,uuid,text,uuid,jsonb) from public,anon,authenticated,service_role;
grant execute on function public.rw_catalog_master_lookup_v1(uuid,uuid,uuid,text),public.rw_catalog_master_append_v1(uuid,uuid,uuid,text,uuid,jsonb) to service_role;
