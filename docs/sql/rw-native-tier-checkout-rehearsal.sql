-- REHEARSAL ONLY. Caller must execute inside rollback savepoint in the local fixture.
-- Does not change either dormant migration payload or public function grants.
do $guard$ begin
 if current_database()<>'rw_warehouse_test' or inet_server_addr() is null then raise exception 'DISPOSABLE_DATABASE_REQUIRED';end if;
end $guard$;
\ir rw-multi-tier-pricing-candidate.sql
do $patch$
declare sig regprocedure:='public.rw_checkout_cash_v1(uuid,uuid,uuid,uuid,uuid,jsonb,bigint,bigint,text,uuid,text)'::regprocedure; src text; acl aclitem[]; ownerid oid; old text:='selected:=case when p_price_mode=''wholesale'' and wholesale is not null and base>=minimum then wholesale else retail end;'; new text;
begin
 select pg_get_functiondef(oid),proacl,proowner into strict src,acl,ownerid from pg_proc where oid=sig;
 if (length(src)-length(replace(src,old,'')))/length(old)<>1 then raise exception 'RW_NATIVE_TIER_SOURCE_DRIFT';end if;
 new:=old||$body$
  if p.metadata ? 'rw_price_tiers_v1' then
   -- Validate the persisted legacy projection and both optional conversions,
   -- even when the requested unit is piece. No silent fallback.
   perform public.rw_assert_versioned_tier_projection_candidate(retail,p.metadata);
   selected:=(public.rw_quote_price_tiers_candidate(retail,p.metadata,item->>'unit',qty::bigint,p_price_mode)->>'unitPriceSatang')::numeric;
  end if;
$body$;
 execute replace(src,old,new);
 if exists(select 1 from pg_proc where oid=sig and (proacl is distinct from acl or proowner<>ownerid)) or has_function_privilege('service_role',sig,'execute') or has_function_privilege('authenticated',sig,'execute') or has_function_privilege('anon',sig,'execute') then raise exception 'RW_NATIVE_TIER_ACL_DRIFT';end if;
end $patch$;
