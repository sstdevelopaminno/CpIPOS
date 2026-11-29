-- Administrative template only; never call from customer application.
-- psql -v tenant_id=... -v branch_id=... -v approver_id=... -v approval_ref=... -f <file>
-- Verify actual IT approver identity and lifecycle acceptance before running.
\set ON_ERROR_STOP on
begin;
set local lock_timeout='3s';
\ir rw-catalog-rental-enroll-core.sql
select pg_temp.rw_catalog_rental_enroll(:'tenant_id'::uuid,:'branch_id'::uuid,:'approver_id'::uuid,btrim(:'approval_ref'));
select stage,catalog_enabled,master_data_enabled,purchasing_enabled,goods_receipt_enabled,transfer_draft_enabled from public.rw_live_branch_release where tenant_id=:'tenant_id'::uuid and branch_id=:'branch_id'::uuid;
drop function pg_temp.rw_catalog_rental_enroll(uuid,uuid,uuid,text);
commit;
