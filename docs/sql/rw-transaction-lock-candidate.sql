-- Disposable-only cooperative serialization protocol.
do $$ begin if current_database()<>'rw_warehouse_test' then raise exception 'DISPOSABLE_DATABASE_REQUIRED';end if;end $$;
create function public.rw_checkout_tenant_lock_candidate(p_tenant uuid)
returns void language plpgsql volatile security invoker set search_path=pg_catalog,public as $lock$
begin
 if current_database()<>'rw_warehouse_test' then raise exception 'DISPOSABLE_DATABASE_REQUIRED';end if;
 if p_tenant is null then raise exception 'RW_TENANT_SCOPE_REQUIRED';end if;
 perform pg_advisory_xact_lock(hashtextextended('rw-checkout-lifecycle-v1:'||p_tenant::text,0));
end $lock$;
revoke all on function public.rw_checkout_tenant_lock_candidate(uuid) from public,anon,authenticated;
grant execute on function public.rw_checkout_tenant_lock_candidate(uuid) to service_role;
