\set ON_ERROR_STOP on
-- Run only after existing synthetic receipt, price and specification tests.
\ir ../../supabase/proposals/optical-lens-add-specification-v2.sql
\ir ../../supabase/proposals/optical-stock-receive-add-v2.sql
insert into public.products(id,tenant_id,branch_id,sku,name,price,stock_deduction_mode,sell_unit,metadata)
select '00000000-0000-4000-8000-000000000298',tenant_id,branch_id,'QA-ADD-LENS','QA ADD lens',price,stock_deduction_mode,sell_unit,
metadata||'{"optical_kind":"lens","optical_lens_name":"Bifocal","optical_lens_sph":1,"optical_lens_cyl":0,"optical_lens_add":2}'::jsonb
from public.products where id='00000000-0000-4000-8000-000000000201';
select set_config('request.jwt.claim.role','service_role',false);
set role service_role;
do $$
declare t uuid:='00000000-0000-4000-8000-000000000001';b uuid:='00000000-0000-4000-8000-000000000011';a uuid:='00000000-0000-4000-8000-000000000101';p uuid:='00000000-0000-4000-8000-000000000298';
pt timestamptz;bt timestamptz;u text;fields jsonb;
begin
 if has_function_privilege('authenticated','public.optical_edit_linked_specification_v2(uuid,uuid,uuid,uuid,timestamptz,timestamptz,jsonb,text)','EXECUTE') then raise exception 'unsafe grants';end if;
 perform public.optical_adjust_stock_tx_v2(t,b,a,'QA-ADD-LENS',3,'synthetic ADD receipt','00000000-0000-4000-8000-000000009981','pos');
 perform public.optical_adjust_stock_tx_v2(t,b,a,'QA-ADD-LENS',3,'synthetic ADD receipt','00000000-0000-4000-8000-000000009981','pos');
 if not exists(select 1 from public.optical_stock_bins where product_id=p and on_hand=3 and lens_add=2 and lens_sph=1) then raise exception 'ADD receipt or replay failed';end if;
 select updated_at,sell_unit into pt,u from public.products where id=p;
 select updated_at into bt from public.optical_stock_bins where product_id=p;
 fields:=jsonb_build_object('unit',u,'brand','QA','model','Bifocal','color','','frame_size','','lens_name','Bifocal','lens_index','1.50','lens_sph',1,'lens_cyl',0,'lens_axis',null,'lens_add',2.5);
 if not public.optical_edit_linked_specification_v2(t,b,a,p,pt,bt,fields,'synthetic ADD correction') then raise exception 'ADD edit failed';end if;
 if not exists(select 1 from public.optical_stock_bins where product_id=p and on_hand=3 and lens_add=2.5) or not exists(select 1 from public.products where id=p and metadata->>'optical_lens_add'='2.5') then raise exception 'ADD edit invariant failed';end if;
end $$;
reset role;
select 'optical_add_scratch_passed' as result;
