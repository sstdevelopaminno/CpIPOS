-- Read-only preflight; run alongside existing rw-release-schema-preflight.sql.
-- A clean result is not permission to install or activate.
begin read only;
with expected(name) as (values ('rw_checkout_release'),('rw_checkout_quotes'),('rw_checkout_quote_lines'),('rw_checkout_tenders'),('rw_checkout_transfer_uses'),('rw_checkout_document_identity')),
lifecycle(name,signature,hash) as (values
 ('claim','app.claim_due_sales_retention_batch(integer)','358cc456620d4a9e0531544beacd12bd'),
 ('purge','app.purge_sales_retention_batch(uuid)','e8d4321a680add7933bd49c4c976f487'),
 ('tenant_purge','app.purge_tenant_business_data(uuid)','9315b60530a17b7953cd190219f55dcf'))
select jsonb_build_object('name_collisions',(select coalesce(jsonb_agg(name),'[]') from expected where to_regclass('public.'||name) is not null),
 'registry_present',to_regclass('public.rw_live_branch_release') is not null,
 'lifecycle_baseline',(select jsonb_object_agg(name,coalesce(md5(pg_get_functiondef(to_regprocedure(signature)))=hash,false)) from lifecycle),
 'lifecycle_review_required',true,'release_authorized',false) as foundation_preflight;
rollback;
