-- Candidate only. Dedicated inventory session permits non-price edits of an
-- existing product. Creation, prices, valuation, deletion and approvals stay
-- in their existing owner/manager workflows.
create function public.rw_inventory_catalog_edit_v1(b uuid,h text,p uuid,v timestamptz,n text,c text,r uuid)
returns jsonb language plpgsql security invoker set search_path=pg_catalog,public as $edit$
declare s jsonb; t uuid; a uuid; old public.products%rowtype; prior public.rw_warehouse_commands%rowtype; cmd jsonb; res jsonb;
begin
 if current_user<>'service_role' then raise exception 'RW_FORBIDDEN';end if;
 if p is null or v is null or r is null or n is null or c is null or length(btrim(n)) not between 1 and 120 or length(btrim(c)) not between 1 and 80 then raise exception 'RW_INVALID_CATALOG';end if;
 s:=public.rw_inventory_session_scope_v1(b,h);
 if s is null then raise exception 'RW_FORBIDDEN';end if;
 t:=(s->>'tenantId')::uuid;a:=(s->>'userId')::uuid;
 perform public.rw_inventory_lock_scope_v1(t,b,a,h);
 s:=public.rw_inventory_session_scope_v1(b,h);
 if s is null or s->>'tenantId'<>t::text or s->>'userId'<>a::text then raise exception 'RW_FORBIDDEN';end if;
 cmd:=jsonb_build_object('operation','inventory_catalog_edit','branch',b,'product',p,'version',v,'name',btrim(n),'category',btrim(c));
 perform pg_advisory_xact_lock(hashtextextended(t::text||':'||r::text,0));
 select * into prior from public.rw_warehouse_commands where tenant_id=t and request_id=r;
 if found then
  if prior.actor_id is distinct from a or prior.payload is distinct from cmd then raise exception 'RW_STOCK_REQUEST_CONFLICT';end if;
  return prior.result||jsonb_build_object('duplicateRequest',true);
 end if;
 perform pg_advisory_xact_lock(hashtextextended('rw_catalog:'||t::text||':'||b::text,0));
 select * into old from public.products where tenant_id=t and branch_id=b and id=p and is_active and deleted_at is null for update;
 if not found or old.updated_at is distinct from v then raise exception 'RW_CATALOG_CONFLICT';end if;
 if exists(select 1 from public.products x where x.tenant_id=t and x.branch_id=b and x.id<>p and x.is_active and x.deleted_at is null and lower(btrim(x.name))=lower(btrim(n))) then raise exception 'RW_DUPLICATE_NAME';end if;
 -- Select only an existing category. Do not silently create master records.
 if not exists(select 1 from public.product_categories x where x.tenant_id=t and x.branch_id=b and x.name=btrim(c)) then raise exception 'RW_CATEGORY_NOT_FOUND';end if;
 update public.products set name=btrim(n),category=btrim(c),updated_at=clock_timestamp() where id=p and tenant_id=t and branch_id=b
 returning jsonb_build_object('productId',id,'sku',sku,'name',name,'category',category,'version',updated_at,'duplicateRequest',false) into res;
 insert into public.rw_warehouse_commands(tenant_id,request_id,actor_id,payload,result) values(t,r,a,cmd,res);
 return res;
end $edit$;
revoke all on function public.rw_inventory_catalog_edit_v1(uuid,text,uuid,timestamptz,text,text,uuid) from public,anon,authenticated,service_role;
grant execute on function public.rw_inventory_catalog_edit_v1(uuid,text,uuid,timestamptz,text,text,uuid) to service_role;
