\set ON_ERROR_STOP on
begin;
do $$ begin if current_database()<>'rw_warehouse_test' then raise exception 'DISPOSABLE_DATABASE_REQUIRED';end if;end $$;
-- Execute the actual CLI-generated tracked migration, not a rewritten fixture.
\ir ../../../supabase/migrations/20261203160836_rw_checkout_foundation_dormant.sql
do $test$ declare n text;
begin
 begin insert into public.rw_checkout_release(tenant_id,branch_id,approval_ref,approved_by) values(gen_random_uuid(),gen_random_uuid(),'fixture install test',gen_random_uuid());
 raise exception 'EXPECTED_EMPTY_FENCE';exception when check_violation then null;end;
 if exists(select 1 from public.rw_checkout_release) then raise exception 'RW_FOUNDATION_NOT_EMPTY';end if;
 foreach n in array array['rw_checkout_release','rw_checkout_quotes','rw_checkout_quote_lines','rw_checkout_tenders','rw_checkout_transfer_uses','rw_checkout_document_identity'] loop
 if exists(select 1 from pg_constraint k where k.conrelid=to_regclass('public.'||n) and k.contype='f' and k.confrelid not in (select c.oid from pg_class c join pg_namespace s on s.oid=c.relnamespace where s.nspname='public' and c.relname in ('rw_checkout_release','rw_checkout_quotes','rw_checkout_quote_lines','rw_checkout_tenders','rw_checkout_transfer_uses','rw_checkout_document_identity'))) then raise exception 'RW_FOUNDATION_EXTERNAL_FK:%',n;end if;
 end loop;
end $test$;
set local role service_role;
do $$ begin
 if (select count(*) from public.rw_checkout_release)<>0 then raise exception 'RW_FOUNDATION_NOT_EMPTY';end if;
 begin insert into public.rw_checkout_release(tenant_id,branch_id,approval_ref,approved_by) values(gen_random_uuid(),gen_random_uuid(),'fixture install test',gen_random_uuid());raise exception 'EXPECTED_DENIAL';exception when insufficient_privilege then null;end;
end $$;
reset role;
rollback;
do $$ begin if to_regclass('public.rw_checkout_release') is not null then raise exception 'RW_FOUNDATION_ROLLBACK_FAILED';end if;end $$;
select 'RW INSTALL PAYLOAD EMPTY FENCE / ACL / ROLLBACK PASSED';
