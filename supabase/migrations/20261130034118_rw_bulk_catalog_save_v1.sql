set local lock_timeout='3s';
-- CANDIDATE ONLY. Install only after tested release. No change to existing feature gates.
-- Each row calls the existing scoped atomic catalogue command. Any failure rolls back the entire batch.
create function public.rw_bulk_catalog_save_v1(p_tenant uuid,p_branch uuid,p_actor uuid,p_rows jsonb)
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
   if not (v_row ?& array['sku','name','category','storePrice','onlinePrice','specialPrice','wholesalePrice','recommended']) or (select count(*) from jsonb_object_keys(v_row))<>8 then raise exception 'RW_INVALID_CATALOG';end if;
   if jsonb_typeof(v_row->'sku')<>'string' or jsonb_typeof(v_row->'name')<>'string' or jsonb_typeof(v_row->'category')<>'string' or jsonb_typeof(v_row->'storePrice')<>'number' or jsonb_typeof(v_row->'recommended')<>'boolean' or jsonb_typeof(v_row->'onlinePrice') not in ('number','null') or jsonb_typeof(v_row->'specialPrice') not in ('number','null') or jsonb_typeof(v_row->'wholesalePrice') not in ('number','null') then raise exception 'RW_INVALID_CATALOG';end if;
   v_result:=v_result||jsonb_build_array(public.rw_catalog_save_v1(p_tenant,p_branch,p_actor,null,null,v_row->>'sku',v_row->>'name',v_row->>'category',(v_row->>'storePrice')::numeric,(v_row->>'onlinePrice')::numeric,(v_row->>'specialPrice')::numeric,(v_row->>'wholesalePrice')::numeric,(v_row->>'recommended')::boolean));
  exception when others then
   v_message:=sqlerrm;
   if sqlstate='23505' then v_message:='RW_DUPLICATE_SKU';end if;
   if v_message not in ('RW_FORBIDDEN','FORBIDDEN_PROCUREMENT','RW_THB_REQUIRED','RW_CATALOG_NOT_ENABLED','RW_INVALID_CATALOG','RW_DUPLICATE_SKU','RW_DUPLICATE_NAME','RW_LIFECYCLE_NOT_ELIGIBLE') then v_message:='RW_CATALOG_UNAVAILABLE';end if;
   raise exception using message=v_message,detail=v_index::text;
  end;
 end loop;
 return v_result;
end $bulk$;
revoke all on function public.rw_bulk_catalog_save_v1(uuid,uuid,uuid,jsonb) from public,anon,authenticated;
grant execute on function public.rw_bulk_catalog_save_v1(uuid,uuid,uuid,jsonb) to service_role;
