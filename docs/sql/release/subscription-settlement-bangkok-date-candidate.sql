-- REVIEW ONLY / NOT A TRACKED SUPABASE MIGRATION.
-- Forward-only business-date candidate; no data repair, RW activation, or grants.
-- Source: read-only production catalog, 2026-12-04, CpiPOS-001.
-- Tested transformation: c95324e29be6a6d45cf1fd4cd4502bebf1937a9c.
-- Keep clone guard until separately reviewed production migration is generated.
-- Caller must use a transaction and roll back the disposable rehearsal.
do $candidate$
declare
  target regprocedure:='public.settle_subscription_payment(uuid,uuid,text,timestamptz,numeric,text)'::regprocedure;
  original pg_catalog.pg_proc%rowtype;
  updated pg_catalog.pg_proc%rowtype;
  source text;
  patched text;
begin
  if current_database()<>'rw_cash_auth_test' or inet_server_addr() is null
    or (select shobj_description(oid,'pg_database') from pg_database where datname=current_database())
       is distinct from 'rw-cash-auth-disposable-v1' then
    raise exception 'RW_DISPOSABLE_FIXTURE_REQUIRED';
  end if;
  select * into strict original from pg_catalog.pg_proc where oid=target;
  source:=pg_get_functiondef(target);
  if md5(source)<>'f21d2c42c9f9965838d138763ea98008' then
    raise exception 'SUBSCRIPTION_SETTLEMENT_SOURCE_DRIFT';
  end if;
  if pg_get_userbyid(original.proowner)<>'postgres'
     or not original.prosecdef
     or original.proconfig is distinct from array['search_path=pg_catalog, public, app']::text[]
     or original.proacl::text is distinct from '{postgres=X/postgres,service_role=X/postgres}'
     or has_function_privilege('anon',target,'execute')
     or has_function_privilege('authenticated',target,'execute')
     or not has_function_privilege('service_role',target,'execute') then
    raise exception 'SUBSCRIPTION_SETTLEMENT_PRIVILEGE_DRIFT';
  end if;
  if (length(source)-length(replace(source,'v_base::date','')))/length('v_base::date')<>4
     or (length(source)-length(replace(source,'v_new_expiry::date','')))/length('v_new_expiry::date')<>4 then
    raise exception 'SUBSCRIPTION_SETTLEMENT_DATE_CAST_DRIFT';
  end if;
  patched:=replace(replace(source,'v_base::date','(v_base at time zone ''Asia/Bangkok'')::date'),
                    'v_new_expiry::date','(v_new_expiry at time zone ''Asia/Bangkok'')::date');
  if md5(patched)<>'00042b96b75b1968f6f5bffd9663d80a' then
    raise exception 'SUBSCRIPTION_SETTLEMENT_CANDIDATE_DRIFT';
  end if;
  execute patched;
  select * into strict updated from pg_catalog.pg_proc where oid=target;
  if md5(pg_get_functiondef(target))<>'00042b96b75b1968f6f5bffd9663d80a'
     or updated.proowner<>original.proowner
     or updated.prosecdef is distinct from original.prosecdef
     or updated.proconfig is distinct from original.proconfig
     or updated.proacl is distinct from original.proacl
     or has_function_privilege('anon',target,'execute')
     or has_function_privilege('authenticated',target,'execute')
     or not has_function_privilege('service_role',target,'execute') then
    raise exception 'SUBSCRIPTION_SETTLEMENT_POSTCONDITION';
  end if;
  raise notice 'RW SETTLEMENT MIGRATION CANDIDATE EXACT SOURCE AND ACL PRESERVED';
end $candidate$;
