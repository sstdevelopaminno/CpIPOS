\set ON_ERROR_STOP on
\ir ../../supabase/proposals/optical-cash-recovery-evidence-v1.sql
grant select on public.order_items to service_role;
set role service_role;
do $$
declare t uuid:='00000000-0000-4000-8000-000000000001';b uuid:='00000000-0000-4000-8000-000000000011';a uuid:='00000000-0000-4000-8000-000000000101';o uuid:='00000000-0000-4000-8000-000000007002';h uuid:='00000000-0000-4000-8000-000000007001';n bigint;
begin
 if current_user<>'service_role' then raise exception 'wrong role';end if;
 select count(*) into n from public.payments;
 if public.optical_cash_recovery_evidence_v1(t,b,a,o)<>'sealed_cash_database_evidence' then raise exception 'sealed evidence missing';end if;
 if public.optical_cash_recovery_evidence_v1(t,b,a,h)<>'manual_reconciliation_required' then raise exception 'historical evidence misclassified';end if;
 if public.optical_cash_recovery_evidence_v1(t,b,a,'00000000-0000-4000-8000-000000009999')<>'not_found' then raise exception 'missing order misclassified';end if;
 begin
 perform public.optical_cash_recovery_evidence_v1(t,b,'00000000-0000-4000-8000-000000000102',o);
 raise exception 'unauthorized evidence allowed';
 exception when others then if sqlerrm<>'OPTICAL_EVIDENCE_FORBIDDEN' then raise;end if;end;
 if (select count(*) from public.payments)<>n then raise exception 'read-only evidence mutated payment';end if;
end $$;
reset role;
select 'optical_cash_recovery_evidence_scratch_passed' as result;
