\set ON_ERROR_STOP on
-- Only synthetic IDs and quantities. No customer data.
do $$begin
 if current_database()<>'rw_warehouse_test' or inet_server_addr() is null or exists(select 1 from public.rw_quantity_only_openings_v1) or exists(select 1 from public.rw_quantity_only_approved_manifests_v1) then raise exception 'RW720_SCALE_DISPOSABLE_ONLY';end if;
end$$;
begin;
update public.products set metadata=metadata-'catalog_count_source' where id='00000000-0000-0000-0000-000000000042';
create temp table rw_scale_rows as
select n,((n-1)/25)+1 as batch,md5('rw720 synthetic product:'||n)::uuid p,md5('rw720 synthetic ingredient:'||n)::uuid i,md5('rw720 synthetic request:'||n)::uuid req,
 10+case when n<=93 then 1 else 0 end as qty
from generate_series(1,743) n;
insert into public.products(id,tenant_id,branch_id,sku,name,stock_deduction_mode,sell_unit,metadata)
select p,'00000000-0000-0000-0000-000000000001','00000000-0000-0000-0000-000000000011','SYN-'||n,'Synthetic item '||n,'recipe_deduction','unit',
 jsonb_build_object('catalog_count_source',jsonb_build_object('unit','unit','counted_quantity',qty,'sources',jsonb_build_array(jsonb_build_object('batch',batch,'line',((n-1)%25)+1,'qty',qty))))
from rw_scale_rows;
insert into public.ingredients(id,tenant_id,branch_id,name,base_unit,quantity_on_hand,avg_unit_cost)
select i,'00000000-0000-0000-0000-000000000001','00000000-0000-0000-0000-000000000011','STOCK:SYN-'||n,'piece',0,0 from rw_scale_rows;
insert into public.recipes(tenant_id,branch_id,product_id,ingredient_id,quantity_per_item)
select '00000000-0000-0000-0000-000000000001','00000000-0000-0000-0000-000000000011',p,i,1 from rw_scale_rows;
insert into public.rw_quantity_only_approved_manifests_v1(tenant_id,branch_id,approved_sha256,manifest,approval_ref)
select tenant_id,branch_id,encode(sha256(convert_to(manifest::text,'UTF8')),'hex'),manifest,'synthetic scale approval'
from (select p.tenant_id,p.branch_id,jsonb_agg(jsonb_build_object('id',p.id,'sku',p.sku,'name',p.name,'unit',p.sell_unit,'source',p.metadata->'catalog_count_source') order by p.id) manifest from public.products p join rw_scale_rows r on r.p=p.id group by p.tenant_id,p.branch_id) m;
create temp table rw_scale_batches as
select r.batch,count(*) n,sum(r.qty) quantity,jsonb_agg(jsonb_build_object('productId',p.id,'requestId',r.req,'expectedUpdatedAt',p.updated_at,'sellUnit',p.sell_unit,'quantity',r.qty,'evidence','synthetic scale batch '||r.batch) order by p.id) payload
from rw_scale_rows r join public.products p on p.id=r.p group by r.batch;
grant select on rw_scale_batches,rw_scale_rows to service_role;
update public.rw_live_branch_release set quantity_only_opening_enabled=true where tenant_id='00000000-0000-0000-0000-000000000001' and branch_id='00000000-0000-0000-0000-000000000011';
commit;
select set_config('rw_fixture.actor','',false);
set role service_role;
-- Deliberately corrupt one quantity in a 25-row batch; no partial side effect.
do $$declare a jsonb;
begin
 select payload into a from rw_scale_batches where batch=1;
 a:=jsonb_set(a,'{24,quantity}','999'::jsonb);
 begin
  perform public.rw_quantity_only_open_bulk_v1('00000000-0000-0000-0000-000000000001','00000000-0000-0000-0000-000000000011','00000000-0000-0000-0000-000000000031',a);
  raise exception 'EXPECTED_FAILURE';
 exception when others then if sqlerrm<>'RW_OPENING_EVIDENCE_MISMATCH' then raise;end if;end;
 if exists(select 1 from public.rw_quantity_only_openings_v1) then raise exception 'RW720_SCALE_PARTIAL';end if;
end$$;
-- Every generated DO statement is a separate committed transaction.
select format($cmd$do $batch$ declare result jsonb; begin
 result:=public.rw_quantity_only_open_bulk_v1('00000000-0000-0000-0000-000000000001','00000000-0000-0000-0000-000000000011','00000000-0000-0000-0000-000000000031',%L::jsonb);
 if (result->>'row_count')::int<>%s or exists(select 1 from jsonb_array_elements(result->'results') j where j->>'valuation_status' is distinct from 'pending_cost' or j->'duplicate_request' is distinct from 'false'::jsonb or j->'unit_cost_after' is distinct from 'null'::jsonb) or (select sum((j->>'quantity_after')::int) from jsonb_array_elements(result->'results') j)<>%s then raise exception 'RW720_SCALE_BATCH';end if;
 raise notice 'RW720_SCALE_BATCH_COMMITTED %%',%s;
end $batch$;$cmd$,payload,n,quantity,batch) from rw_scale_batches order by batch
\gexec
-- Replay all batches with the same immutable request IDs and original versions.
select format($cmd$do $batch$ declare result jsonb;begin
 result:=public.rw_quantity_only_open_bulk_v1('00000000-0000-0000-0000-000000000001','00000000-0000-0000-0000-000000000011','00000000-0000-0000-0000-000000000031',%L::jsonb);
 if (result->>'row_count')::int<>%s or exists(select 1 from jsonb_array_elements(result->'results') j where j->'duplicate_request' is distinct from 'true'::jsonb) then raise exception 'RW720_SCALE_REPLAY';end if;
end $batch$;$cmd$,payload,n) from rw_scale_batches order by batch
\gexec
reset role;
do $$begin
 if (select count(*) from public.rw_quantity_only_openings_v1)<>743
 or (select sum(quantity) from public.rw_quantity_only_openings_v1)<>7523
 or (select count(*) from public.rw_quantity_only_resolutions_v1)<>0
 or (select count(*) from public.stock_movements where reason='RW_QUANTITY_ONLY_OPENING_PENDING_COST')<>743
 or (select count(*) from public.manager_pin_approvals where action='stock_adjustment' and consumed_at is not null)<>743
 or (select count(*) from public.rw_warehouse_commands)<>743
 or (select count(*) from public.audit_logs where action='rw_quantity_only_opening')<>743
 or exists(select 1 from rw_scale_rows r left join public.ingredients i on i.id=r.i left join public.rw_quantity_only_openings_v1 o on o.product_id=r.p and o.ingredient_id=r.i where i.quantity_on_hand is distinct from r.qty::numeric or i.avg_unit_cost is distinct from 0::numeric or o.quantity is distinct from r.qty or o.request_id is distinct from r.req)
 or not exists(select 1 from public.ingredients where id='00000000-0000-0000-0000-000000000051' and quantity_on_hand=10 and avg_unit_cost=2)
 then raise exception 'RW720_SCALE_RECONCILE';end if;
end$$;
set role authenticated;
select set_config('rw_fixture.actor','00000000-0000-0000-0000-000000000031',false);
do $$begin
 if (select count(*) from public.customer_portal_products_v2('00000000-0000-0000-0000-000000000001','00000000-0000-0000-0000-000000000011') where sku like 'SYN-%' and available_quantity=0)<>743 then raise exception 'RW720_SCALE_PORTAL';end if;
end$$;
reset role;
update public.rw_live_branch_release set quantity_only_opening_enabled=false where tenant_id='00000000-0000-0000-0000-000000000001' and branch_id='00000000-0000-0000-0000-000000000011';
select 'RW720_SYNTHETIC_30_COMMITTED_BATCHES_743_SKU_7523_UNITS_REPLAY_30_QUARANTINE_RECONCILIATION_PASS';
