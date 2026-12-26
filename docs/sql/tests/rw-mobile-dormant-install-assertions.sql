\set ON_ERROR_STOP on
-- Existing synthetic registered A1-A5 database only; no production connection.
do $guard$ begin
 if current_database()<>'rw_registered_migration_test' or
 (select shobj_description(oid,'pg_database') from pg_database where datname=current_database()) is distinct from 'CPI_RW_REGISTERED_MIGRATION_DISPOSABLE'
 then raise exception 'RW_MOBILE_DISPOSABLE_REQUIRED';end if;
end $guard$;
begin;
-- These columns already exist in Primary's observed catalog; supplement the
-- older synthetic baseline, never customer data or live schema.
alter table public.pos_sessions add column if not exists metadata jsonb not null default '{}';
alter table public.branch_devices add column if not exists metadata jsonb not null default '{}';
alter table public.shifts add column if not exists metadata jsonb not null default '{}',
 add column if not exists opened_by uuid,add column if not exists opening_cash numeric(12,2),
 add column if not exists closed_at timestamptz,add column if not exists closed_by uuid,
 add column if not exists closing_cash numeric(12,2),add column if not exists expected_cash numeric(12,2),
 add column if not exists actual_cash numeric(12,2);
create temporary table a6_shared_before on commit drop as
select t.oid,pg_get_triggerdef(t.oid) as def from pg_trigger t
where not t.tgisinternal and t.tgrelid in ('public.orders'::regclass,'public.payments'::regclass,'public.order_items'::regclass,'public.rw_checkout_quotes'::regclass);
\ir ../release/rw-mobile-counter-dormant-draft.sql

do $test$
declare obj regclass; fn regprocedure; n text; r text; cnt bigint; a uuid:=gen_random_uuid(); b uuid:=gen_random_uuid(); s uuid:=gen_random_uuid();
begin
 foreach n in array array['app.rw_mobile_shared_release_v1','app.rw_mobile_close_receipts_v1'] loop
  obj:=to_regclass(n);
  if obj is null or not exists(select 1 from pg_class where oid=obj and relrowsecurity)
   or not exists(select 1 from pg_constraint where conrelid=obj and conname='rw_mobile_install_empty_fence' and convalidated and pg_get_expr(conbin,conrelid)='false')
  then raise exception 'RW_MOBILE_DORMANT_TABLE:%',n; end if;
  execute format('select count(*) from %s',obj) into cnt;
  if cnt<>0 then raise exception 'RW_MOBILE_DORMANT_TABLE_NOT_EMPTY:%',n;end if;
  foreach r in array array['anon','authenticated','service_role'] loop
   if has_table_privilege(r,obj,'SELECT,INSERT,UPDATE,DELETE,TRUNCATE,REFERENCES,TRIGGER')
    or has_any_column_privilege(r,obj,'SELECT,INSERT,UPDATE,REFERENCES') then raise exception 'RW_MOBILE_DORMANT_TABLE_ACL:%:%',n,r;end if;
  end loop;
 end loop;
 foreach n in array array[
 'app.rw_mobile_checkout_actor_v1(uuid,uuid,uuid,uuid)',
 'app.rw_mobile_legacy_shift_block_v1(uuid,uuid,uuid)',
 'app.rw_mobile_shift_reconcile_v1(uuid,uuid,uuid,uuid,bigint)',
 'app.rw_mobile_atomic_close_impl_v1(uuid,uuid,uuid,uuid,bigint)',
 'app.rw_exclusive_insert_fence_v1()','app.rw_exclusive_mutation_fence_v1()',
 'app.rw_registered_quote_fence_v1()',
 'app.rw_cash_current_scope_v1(uuid,uuid,uuid,uuid)',
 'public.rw_checkout_cash_v1(uuid,uuid,uuid,uuid,uuid,jsonb,bigint,bigint,text,uuid,text)',
 'public.rw_cash_register_intent_v1(uuid,uuid,uuid,uuid,uuid,jsonb,bigint,bigint,text,uuid,text)',
 'public.rw_cash_pending_v1(uuid,uuid,uuid,uuid)',
 'public.rw_cash_reconcile_atomic_v1(uuid,uuid,uuid,uuid,uuid)',
 'public.rw_cash_ack_paid_v1(uuid,uuid,uuid,uuid,uuid,uuid,bigint,bigint,bigint)',
 'public.rw_mobile_atomic_close_v1(uuid,uuid,uuid,uuid,bigint)',
 'public.rw_mobile_close_receipt_v1(uuid,uuid,uuid,uuid,uuid)'] loop
  fn:=to_regprocedure(n);
  if fn is null or exists(select 1 from pg_proc where oid=fn and prosecdef) then raise exception 'RW_MOBILE_DORMANT_RPC:%',n; end if;
  foreach r in array array['anon','authenticated','service_role'] loop
   if has_function_privilege(r,fn,'EXECUTE') then raise exception 'RW_MOBILE_DORMANT_RPC_ACL:%:%',n,r;end if;
  end loop;
 end loop;
 if exists(
  (select t.oid,pg_get_triggerdef(t.oid) from pg_trigger t where not t.tgisinternal and t.tgrelid in ('public.orders'::regclass,'public.payments'::regclass,'public.order_items'::regclass,'public.rw_checkout_quotes'::regclass))
  except select oid,def from a6_shared_before)
 or exists(select oid,def from a6_shared_before except select t.oid,pg_get_triggerdef(t.oid) from pg_trigger t where not t.tgisinternal)
 then raise exception 'RW_MOBILE_SHARED_TRIGGER_DRIFT';end if;
 -- Hard fence holds even with privileged execution; no actual enrollment.
 begin
  insert into app.rw_mobile_shared_release_v1 values(a,b);
  raise exception 'EXPECTED_DORMANT_DENIAL';
 exception when check_violation then null;end;
 begin
  insert into app.rw_mobile_close_receipts_v1 values(a,b,s,a,s,gen_random_uuid(),'{}',now());
  raise exception 'EXPECTED_DORMANT_DENIAL';
 exception when check_violation then null;end;
 begin
  perform public.rw_mobile_atomic_close_v1(a,b,a,s,0);
  raise exception 'EXPECTED_DORMANT_DENIAL';
 exception when others then if sqlerrm<>'RW_CHECKOUT_NOT_RELEASED' then raise;end if;end;
 if app.rw_mobile_legacy_shift_block_v1(a,b,s) then raise exception 'RW_MOBILE_DORMANT_BLOCKS_LEGACY';end if;
 raise notice 'RW_MOBILE_A6_DORMANT_2_TABLES_15_RPC_ACL_NO_SHARED_TRIGGER_PASS';
end $test$;
-- A7 writer compile rehearsal only: retain A1-A6 hard fences and synthetic
-- rows. No transaction is authorized, and all DDL below rolls back.
alter table public.tenant_subscription_contracts add column if not exists started_at timestamptz,
 add column if not exists amount_per_cycle numeric;
alter table public.tenant_data_lifecycle add column if not exists trial_expires_at timestamptz,
 add column if not exists payment_review_status text;
\ir ../release/rw-mobile-trial-new-sale-boundary-draft.sql
\ir ../release/rw-mobile-trial-writer-integration-draft.sql
do $trial_install$
declare sig regprocedure:='public.rw_checkout_cash_v1(uuid,uuid,uuid,uuid,uuid,jsonb,bigint,bigint,text,uuid,text)'::regprocedure;
 scope_id uuid:=gen_random_uuid(); body text;
begin
 select pg_get_functiondef(sig) into strict body;
 if (length(body)-length(replace(body,'app.rw_mobile_trial_new_sale_eligible_v1(','')))/length('app.rw_mobile_trial_new_sale_eligible_v1(')<>4
 then raise exception 'RW_TRIAL_WRITER_CHECKPOINT_DRIFT';end if;
 foreach body in array array['anon','authenticated','service_role'] loop
  if has_function_privilege(body,sig,'EXECUTE') or has_function_privilege(body,'app.rw_mobile_trial_new_sale_eligible_v1(uuid,uuid,uuid,uuid)','EXECUTE')
  then raise exception 'RW_TRIAL_WRITER_GRANT';end if;
 end loop;
 begin
  perform public.rw_checkout_cash_v1(scope_id,scope_id,scope_id,scope_id,scope_id,'[{}]'::jsonb,1,1,'retail',scope_id,'test');
  raise exception 'EXPECTED_DORMANT_DENIAL';
 exception when others then if sqlerrm<>'RW_CHECKOUT_NOT_RELEASED' then raise;end if;end;
 raise notice 'RW_TRIAL_WRITER_COMPILE_HARD_FENCE_PASS: NO FINANCIAL WRITE OR ACTIVATION';
end $trial_install$;
\ir ../release/rw-mobile-trial-closed-shift-boundary-draft.sql
\ir ../release/rw-mobile-trial-recovery-integration-draft.sql
do $recovery_test$
declare n text; role_name text; scope_id uuid:=gen_random_uuid(); fn regprocedure;
begin
 foreach n in array array[
 'app.rw_mobile_trial_closed_shift_eligible_v1(uuid,uuid,uuid,uuid,uuid)',
 'app.rw_cash_current_scope_v1(uuid,uuid,uuid,uuid)',
 'public.rw_cash_register_intent_v1(uuid,uuid,uuid,uuid,uuid,jsonb,bigint,bigint,text,uuid,text)',
 'public.rw_cash_reconcile_atomic_v1(uuid,uuid,uuid,uuid,uuid)',
 'public.rw_cash_ack_paid_v1(uuid,uuid,uuid,uuid,uuid,uuid,bigint,bigint,bigint)',
 'app.rw_mobile_atomic_close_impl_v1(uuid,uuid,uuid,uuid,bigint)',
 'public.rw_mobile_close_receipt_v1(uuid,uuid,uuid,uuid,uuid)'] loop
  fn:=to_regprocedure(n);
  if fn is null or exists(select 1 from pg_proc where oid=fn and prosecdef) then raise exception 'RW_TRIAL_RECOVERY_FUNCTION:%',n;end if;
  foreach role_name in array array['anon','authenticated','service_role'] loop
   if has_function_privilege(role_name,fn,'execute') then raise exception 'RW_TRIAL_RECOVERY_ACL:%',n;end if;
  end loop;
 end loop;
 if app.rw_mobile_trial_closed_shift_eligible_v1(scope_id,scope_id,scope_id,scope_id,scope_id)
 then raise exception 'RW_TRIAL_CLOSE_SCOPE_LEAK';end if;
 begin
  perform public.rw_cash_register_intent_v1(scope_id,scope_id,scope_id,scope_id,scope_id,'[{}]'::jsonb,1,1,'retail',scope_id,'test');
  raise exception 'EXPECTED_DORMANT_DENIAL';
 exception when others then if sqlerrm<>'RW_CHECKOUT_NOT_RELEASED' then raise;end if;end;
 begin
  perform public.rw_mobile_atomic_close_v1(scope_id,scope_id,scope_id,scope_id,0);
  raise exception 'EXPECTED_DORMANT_DENIAL';
 exception when others then if sqlerrm<>'RW_CHECKOUT_NOT_RELEASED' then raise;end if;end;
 raise notice 'RW_TRIAL_RECOVERY_COMPILE_HARD_FENCE_PASS; NO FINANCIAL WRITE';
end $recovery_test$;
\ir ../release/rw-mobile-expired-trial-evidence-draft.sql
do $expiry_acl$ begin
 if has_function_privilege('anon','app.rw_mobile_expired_trial_payment_evidence_v1(uuid,uuid,uuid,uuid,uuid)','execute')
 or has_function_privilege('authenticated','app.rw_mobile_expired_trial_payment_evidence_v1(uuid,uuid,uuid,uuid,uuid)','execute')
 or has_function_privilege('service_role','app.rw_mobile_expired_trial_payment_evidence_v1(uuid,uuid,uuid,uuid,uuid)','execute') then raise exception 'RW_TRIAL_EXPIRY_ACL';end if;
end $expiry_acl$;
\ir rw-mobile-trial-transaction-e2e.sql
rollback;
do $rollback$ begin
 if to_regprocedure('app.rw_mobile_expired_trial_payment_evidence_v1(uuid,uuid,uuid,uuid,uuid)') is not null
 or to_regprocedure('app.rw_mobile_trial_closed_shift_eligible_v1(uuid,uuid,uuid,uuid,uuid)') is not null
 or to_regprocedure('app.rw_mobile_trial_new_sale_eligible_v1(uuid,uuid,uuid,uuid)') is not null
 or to_regclass('app.rw_mobile_shared_release_v1') is not null or to_regclass('app.rw_mobile_close_receipts_v1') is not null
 or to_regprocedure('public.rw_mobile_atomic_close_v1(uuid,uuid,uuid,uuid,bigint)') is not null
 or to_regprocedure('public.rw_mobile_close_receipt_v1(uuid,uuid,uuid,uuid,uuid)') is not null
 or to_regprocedure('app.rw_exclusive_mutation_fence_v1()') is not null
 then raise exception 'RW_MOBILE_A6_ROLLBACK_FAILED';end if;
end $rollback$;
select 'RW_MOBILE_A6_DORMANT_ROLLBACK_VERIFIED';
