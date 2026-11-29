-- READ ONLY: CUSTOM RW transfer production release checks. Never a release authorization.
begin read only;
with labels as (
 select array_agg(enumlabel::text order by enumsortorder) as vals from pg_enum
 where enumtypid='public.stock_movement_type'::regtype
), routines as (
 select n.nspname::text as schema_name,p.proname::text as name,md5(pg_get_functiondef(p.oid)) as body_md5,
 p.prosrc as body from pg_proc p join pg_namespace n on n.oid=p.pronamespace
 where p.prokind='f' and n.nspname in ('public','app') and p.prosrc ~* 'stock_movements|stock_movement_type'
), lifecycle as (
 select name,body_md5,
 case when name='claim_due_sales_retention_batch' then 'REVIEW_ALL_MOVEMENT_RETENTION'
 when name='purge_sales_retention_batch' then 'REVIEW_IMMUTABLE_RECEIPT_PURGE'
 when name='purge_tenant_business_data' then 'REVIEW_TENANT_RESET'
 when name='it_delete_tenant_cascade' then 'REVIEW_TENANT_CASCADE'
 else 'REVIEW_CONSUMER' end as required_review
 from routines where name in ('claim_due_sales_retention_batch','purge_sales_retention_batch','purge_tenant_business_data','it_delete_tenant_cascade')
), guards as (
 select tgname,tgenabled,pg_get_triggerdef(oid) as definition from pg_trigger where tgrelid='public.stock_movements'::regclass and not tgisinternal
), indexes as (
 select indexname,indexdef from pg_indexes where schemaname='public' and tablename='stock_movements'
), scoped as (
 select count(*) as enrolled from public.rw_live_branch_release
)
select jsonb_build_object(
 'movement_labels',(select vals from labels),
 'legacy_enum_baseline_matches',(select vals=array['purchase','sale_deduction','manual_adjustment','waste','sale_void_restore'] from labels),
 'legacy_pin_guard_enabled',exists(select 1 from guards where tgname='trg_stock_adjustment_guard' and tgenabled in ('O','A')),
 'guards',(select jsonb_agg(to_jsonb(g)) from guards g),
 'request_indexes',(select jsonb_agg(to_jsonb(i)) from indexes i where indexdef ilike '%request_id%'),
 'consumers',(select jsonb_agg(jsonb_build_object('schema',schema_name,'name',name,'body_md5',body_md5) order by schema_name,name) from routines),
 'lifecycle_review',(select jsonb_agg(to_jsonb(l) order by name) from lifecycle l),
 'enrolled_branches',(select enrolled from scoped),
 'transfer_rows',(select count(*) from public.rw_warehouse_transfers),
 'ledger_rows',(select count(*) from public.rw_warehouse_ledger),
 'release_authorized',false,
 'release_blockers',jsonb_build_array('repository consumer review','sales retention vs immutable RW receipt','tenant/branch reset and archival lifecycle','authenticated hardware UAT','branch valuation and finance evidence')
) as rw_transfer_release_preflight;
rollback;
