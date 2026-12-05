-- Only the disposable registered-migration clone; A1-A4 and A5 draft installed.
do $gate$
declare n text; r text; obj regclass; fn regprocedure; ct bigint;
begin
 if current_database()<>'rw_registered_migration_test' or
 (select shobj_description(oid,'pg_database') from pg_database where datname=current_database()) is distinct from 'CPI_RW_REGISTERED_MIGRATION_DISPOSABLE'
 then raise exception 'RW_RECOVERY_DISPOSABLE_REQUIRED';end if;
 foreach n in array array['public.rw_cash_intents_v1','public.rw_cash_cancel_audit_v1','public.rw_cash_resolution_audit_v1','public.rw_cash_reversal_review_v1'] loop
  obj:=to_regclass(n);
  if obj is null or not exists(select 1 from pg_class where oid=obj and relrowsecurity) then raise exception 'RW_RECOVERY_RLS:%',n;end if;
  if not exists(select 1 from pg_constraint where conrelid=obj and conname='rw_recovery_install_empty_fence' and convalidated and pg_get_expr(conbin,conrelid)='false') then raise exception 'RW_RECOVERY_HARD_FENCE:%',n;end if;
  execute format('select count(*) from %s',obj) into ct;
  if ct<>0 then raise exception 'RW_RECOVERY_NOT_EMPTY:%',n;end if;
  foreach r in array array['anon','authenticated','service_role'] loop
   if has_table_privilege(r,obj,'SELECT,INSERT,UPDATE,DELETE,TRUNCATE,REFERENCES,TRIGGER') or has_any_column_privilege(r,obj,'SELECT,INSERT,UPDATE,REFERENCES') then raise exception 'RW_RECOVERY_ACL:%:%',n,r;end if;
  end loop;
 end loop;
 foreach n in array array['app.rw_cash_current_scope_v1(uuid,uuid,uuid,uuid)','public.rw_cash_register_intent_v1(uuid,uuid,uuid,uuid,uuid,jsonb,bigint,bigint,text,uuid,text)','public.rw_cash_reconcile_atomic_v1(uuid,uuid,uuid,uuid,uuid)','public.rw_cash_pending_v1(uuid,uuid,uuid,uuid)','public.rw_cash_ack_paid_v1(uuid,uuid,uuid,uuid,uuid,uuid,bigint,bigint,bigint)','public.rw_cash_cancel_uncommitted_v1(uuid,uuid,uuid,uuid,uuid,text,text)','public.rw_cash_request_reversal_v1(uuid,uuid,uuid,uuid,uuid,uuid,text)','public.rw_cash_compensation_plan_v1(uuid,uuid,uuid,uuid,uuid)'] loop
  fn:=to_regprocedure(n);
  if fn is null or exists(select 1 from pg_proc where oid=fn and prosecdef) then raise exception 'RW_RECOVERY_FUNCTION:%',n;end if;
  foreach r in array array['anon','authenticated','service_role'] loop
   if has_function_privilege(r,fn,'EXECUTE') then raise exception 'RW_RECOVERY_EXECUTE:%:%',n,r;end if;
  end loop;
 end loop;
 begin
  perform public.rw_cash_register_intent_v1(gen_random_uuid(),gen_random_uuid(),gen_random_uuid(),gen_random_uuid(),gen_random_uuid(),'[]',100,100,'retail',gen_random_uuid(),'fixture');
  raise exception 'EXPECTED_DENIAL';
 exception when others then if sqlerrm<>'RW_CHECKOUT_NOT_RELEASED' then raise;end if;end;
 if exists(select 1 from pg_trigger where not tgisinternal and tgname in ('rw_exclusive_order_insert_v1','rw_exclusive_payment_insert_v1','rw_exclusive_item_insert_v1','rw_registered_quote_insert_v1','rw_exclusive_order_mutation_v1','rw_exclusive_payment_mutation_v1','rw_exclusive_item_mutation_v1')) then raise exception 'RW_RECOVERY_SHARED_TRIGGER_LEAK';end if;
 raise notice 'RW_RECOVERY_DORMANT_INSTALL_4_RELATIONS_8_RPC_PASS';
end $gate$;
