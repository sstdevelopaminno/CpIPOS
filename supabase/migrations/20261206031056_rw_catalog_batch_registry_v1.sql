begin;
set local lock_timeout='3s';
-- Review-only candidate. Install/test in one transaction; not a production migration.
-- Reuse the existing scoped catalogue writer; never post stock, cost or finance.
create table public.rw_catalog_batches_v1(
 id bigint generated always as identity (maxvalue 999999999999) primary key,
 batch_no text generated always as ('RWB-'||lpad(id::text,12,'0')) stored unique,
 tenant_id uuid not null references public.tenants(id),
 branch_id uuid not null references public.branches(id),
 request_id uuid not null,
 created_by uuid not null,
 created_at timestamptz not null default clock_timestamp(),
 kind text not null check(kind in ('template','report')),
 product_ids uuid[] not null default '{}',
 import_rows jsonb,
 import_result jsonb,
 imported_at timestamptz,
 unique(tenant_id,branch_id,request_id),
 check(cardinality(product_ids)<=1000),
 check((import_rows is null)=(import_result is null) and (import_result is null)=(imported_at is null)),
 check(kind='template' or (cardinality(product_ids)>0 and import_rows is null)),
 check(import_rows is null or (kind='template' and jsonb_typeof(import_rows)='array' and jsonb_array_length(import_rows) between 1 and 50 and jsonb_typeof(import_result)='array' and cardinality(product_ids)=jsonb_array_length(import_rows) and jsonb_array_length(import_result)=cardinality(product_ids)))
);
alter table public.rw_catalog_batches_v1 enable row level security;
revoke all on public.rw_catalog_batches_v1 from public,anon,authenticated,service_role;
revoke all on sequence public.rw_catalog_batches_v1_id_seq from public,anon,authenticated,service_role;
grant select,insert on public.rw_catalog_batches_v1 to service_role;
grant update(product_ids,import_rows,import_result,imported_at) on public.rw_catalog_batches_v1 to service_role;
grant usage,select on sequence public.rw_catalog_batches_v1_id_seq to service_role;

create function public.rw_catalog_batch_scope_v1(t uuid,b uuid,a uuid)
returns void language plpgsql security invoker set search_path=pg_catalog,public as $scope$
begin
 if current_user<>'service_role' or t is null or b is null or a is null then raise exception 'RW_FORBIDDEN';end if;
 perform public.rw_require_live_actor_v1(t,b,a,false);
 if not exists(select 1 from public.rw_live_branch_release where tenant_id=t and branch_id=b and stage='readiness' and catalog_enabled) then raise exception 'RW_CATALOG_NOT_ENABLED';end if;
end $scope$;
revoke all on function public.rw_catalog_batch_scope_v1(uuid,uuid,uuid) from public,anon,authenticated,service_role;
grant execute on function public.rw_catalog_batch_scope_v1(uuid,uuid,uuid) to service_role;

create function public.rw_catalog_batch_issue_v1(t uuid,b uuid,a uuid,r uuid,k text,ids uuid[])
returns jsonb language plpgsql security invoker set search_path=pg_catalog,public as $issue$
declare v public.rw_catalog_batches_v1%rowtype;
begin
 perform public.rw_catalog_batch_scope_v1(t,b,a);
 if r is null or k is null or k not in ('template','report') or ids is null or array_position(ids,null) is not null or cardinality(ids)>1000
 or (k='template' and cardinality(ids)<>0) or (k='report' and cardinality(ids)=0)
 or cardinality(ids)<>(select count(distinct x) from unnest(ids) x) then raise exception 'RW_BATCH_INVALID';end if;
 perform pg_advisory_xact_lock(hashtextextended('rw_batch:'||t::text||':'||b::text||':'||r::text,0));
 select * into v from public.rw_catalog_batches_v1 where tenant_id=t and branch_id=b and request_id=r;
 if found then
  if v.created_by<>a or v.kind<>k or (k='report' and v.product_ids<>ids) then raise exception 'RW_BATCH_CONFLICT';end if;
  return jsonb_build_object('batchNo',v.batch_no,'kind',v.kind,'createdAt',v.created_at);
 end if;
 if k='report' and (select count(*) from public.products p where p.tenant_id=t and p.branch_id=b and p.id=any(ids) and p.is_active and p.deleted_at is null)<>cardinality(ids) then raise exception 'RW_BATCH_SCOPE';end if;
 insert into public.rw_catalog_batches_v1(tenant_id,branch_id,request_id,created_by,kind,product_ids)
 values(t,b,r,a,k,ids) returning * into v;
 return jsonb_build_object('batchNo',v.batch_no,'kind',v.kind,'createdAt',v.created_at);
end $issue$;

create function public.rw_catalog_batch_import_v1(t uuid,b uuid,a uuid,n text,rows jsonb)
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
 result:=public.rw_bulk_catalog_save_v1(t,b,a,rows);
 select array_agg((x.value->>'id')::uuid order by x.ordinality) into ids from jsonb_array_elements(result) with ordinality x(value,ordinality);
 if cardinality(ids) is distinct from jsonb_array_length(rows) or array_position(ids,null) is not null then raise exception 'RW_BATCH_RESULT';end if;
 update public.rw_catalog_batches_v1 set product_ids=ids,import_rows=rows,import_result=result,imported_at=clock_timestamp() where id=v.id;
 return jsonb_build_object('batchNo',n,'products',result);
end $import$;

create function public.rw_catalog_batch_lookup_v1(t uuid,b uuid,a uuid,n text)
returns jsonb language plpgsql security invoker set search_path=pg_catalog,public as $lookup$
declare v public.rw_catalog_batches_v1%rowtype;
begin
 perform public.rw_catalog_batch_scope_v1(t,b,a);
 if n is null or n !~ '^RWB-[0-9]{12}$' then raise exception 'RW_BATCH_INVALID';end if;
 select * into v from public.rw_catalog_batches_v1 where tenant_id=t and branch_id=b and batch_no=n;
 if not found then raise exception 'RW_BATCH_NOT_FOUND';end if;
 return jsonb_build_object('batchNo',v.batch_no,'kind',v.kind,'createdAt',v.created_at,'importedAt',v.imported_at,'productIds',v.product_ids);
end $lookup$;

revoke all on function public.rw_catalog_batch_issue_v1(uuid,uuid,uuid,uuid,text,uuid[]),public.rw_catalog_batch_import_v1(uuid,uuid,uuid,text,jsonb),public.rw_catalog_batch_lookup_v1(uuid,uuid,uuid,text) from public,anon,authenticated,service_role;
grant execute on function public.rw_catalog_batch_issue_v1(uuid,uuid,uuid,uuid,text,uuid[]),public.rw_catalog_batch_import_v1(uuid,uuid,uuid,text,jsonb),public.rw_catalog_batch_lookup_v1(uuid,uuid,uuid,text) to service_role;

commit;
