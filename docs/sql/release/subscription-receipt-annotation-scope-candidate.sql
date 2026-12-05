-- REVIEW ONLY. Disposable rehearsal; not an installable Production migration.
-- Scope: enforce tenant/receipt referential integrity without changing historical
-- data, annotation permissions, fiscal documents or settlement behavior.
-- Production catalog inspected 2026-12-04: separate FKs, RLS, no invalid rows.
do $candidate$
declare
 receipt_acl aclitem[];
 annotation_acl aclitem[];
begin
 if current_database()<>'rw_cash_auth_test' or inet_server_addr() is null
 or (select shobj_description(oid,'pg_database') from pg_database where datname=current_database()) is distinct from 'rw-cash-auth-disposable-v1'
 then raise exception 'RW_DISPOSABLE_FIXTURE_REQUIRED';end if;
 if (select count(*) from pg_class where oid in ('public.tenant_subscription_receipts'::regclass,'public.tenant_subscription_receipt_annotations'::regclass) and relrowsecurity)<>2
 then raise exception 'RW_ANNOTATION_RLS_REQUIRED';end if;
 -- Lock both tables in a fixed order; caller owns the rollback transaction.
 perform set_config('lock_timeout','3s',true);
 lock table public.tenant_subscription_receipts in share row exclusive mode;
 lock table public.tenant_subscription_receipt_annotations in share row exclusive mode;
 select relacl into receipt_acl from pg_class where oid='public.tenant_subscription_receipts'::regclass;
 select relacl into annotation_acl from pg_class where oid='public.tenant_subscription_receipt_annotations'::regclass;
 if exists(select 1 from public.tenant_subscription_receipt_annotations a left join public.tenant_subscription_receipts r on r.id=a.receipt_id where r.id is null or a.tenant_id is distinct from r.tenant_id)
 then raise exception 'RW_ANNOTATION_HISTORICAL_SCOPE_CONFLICT';end if;
 alter table public.tenant_subscription_receipts add constraint rw_receipt_tenant_identity_candidate unique(tenant_id,id);
 alter table public.tenant_subscription_receipt_annotations add constraint rw_annotation_tenant_receipt_candidate foreign key(tenant_id,receipt_id) references public.tenant_subscription_receipts(tenant_id,id) on delete restrict;
 if not exists(select 1 from pg_constraint where conrelid='public.tenant_subscription_receipt_annotations'::regclass and conname='rw_annotation_tenant_receipt_candidate' and convalidated and contype='f')
 or receipt_acl is distinct from (select relacl from pg_class where oid='public.tenant_subscription_receipts'::regclass)
 or annotation_acl is distinct from (select relacl from pg_class where oid='public.tenant_subscription_receipt_annotations'::regclass)
 then raise exception 'RW_ANNOTATION_CANDIDATE_POSTCONDITION';end if;
 raise notice 'RW ANNOTATION MIGRATION CANDIDATE VALIDATED / ACL PRESERVED';
end $candidate$;
