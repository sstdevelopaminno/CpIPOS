-- Real Auth identity contract. Private, no externally callable grants.
-- The exact body is exercised with real local GoTrue AAL2 JWTs in Auth UAT.
create function app.rw_finance_accountant_identity_v1(p_tenant uuid,p_branch uuid)
returns uuid language plpgsql volatile security invoker set search_path=pg_catalog as $auth$
declare actor uuid; sid uuid; claims jsonb;
begin
 if current_setting('role',true) is distinct from 'authenticated' or p_tenant is null or p_branch is null then
  raise exception 'RW_FINANCE_AUTH_REQUIRED' using errcode='42501';
 end if;
 actor:=auth.uid();claims:=auth.jwt();
 if actor is null or claims->>'aal' is distinct from 'aal2' or coalesce(claims->>'session_id','')='' then
  raise exception 'RW_FINANCE_AUTH_REQUIRED' using errcode='42501';
 end if;
 begin
  sid:=(claims->>'session_id')::uuid;
  if to_timestamp((claims->>'exp')::double precision)<=clock_timestamp() or claims->>'exp' is null then
   raise exception 'RW_FINANCE_AUTH_REQUIRED' using errcode='42501';
  end if;
 exception when invalid_text_representation or numeric_value_out_of_range then
  raise exception 'RW_FINANCE_AUTH_REQUIRED' using errcode='42501';
 end;
 perform 1 from public.tenants where id=p_tenant and is_active for update;
 if not found then raise exception 'RW_FINANCE_SCOPE_DENIED' using errcode='42501';end if;
 perform 1 from public.branches where id=p_branch and tenant_id=p_tenant and is_active for share;
 if not found then raise exception 'RW_FINANCE_SCOPE_DENIED' using errcode='42501';end if;
 perform 1 from public.user_branch_roles r join public.users_profiles u on u.id=r.user_id
 where r.tenant_id=p_tenant and r.branch_id=p_branch and r.user_id=actor and r.role::text='accountant' and u.is_active for share of r,u;
 if not found or (select count(*) from public.user_branch_roles where tenant_id=p_tenant and branch_id=p_branch and user_id=actor)<>1 then
  raise exception 'RW_FINANCE_SCOPE_DENIED' using errcode='42501';
 end if;
 perform 1 from auth.sessions s where s.id=sid and s.user_id=actor and s.aal::text='aal2' and (s.not_after is null or s.not_after>clock_timestamp()) for share;
 if not found or to_timestamp((claims->>'exp')::double precision)<=clock_timestamp() then
  raise exception 'RW_FINANCE_SESSION_DENIED' using errcode='42501';
 end if;
 return actor;
end $auth$;
revoke all on function app.rw_finance_accountant_identity_v1(uuid,uuid) from public,anon,authenticated,service_role;
