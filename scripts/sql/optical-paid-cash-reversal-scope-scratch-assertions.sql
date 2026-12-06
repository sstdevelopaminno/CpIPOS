-- Synthetic only. Run after initial full reversal; independent sibling branch.
\set ON_ERROR_STOP on
insert into public.branches(id,tenant_id,name) values
('00000000-0000-4000-8000-000000000012','00000000-0000-4000-8000-000000000001','Optical sibling QA');
insert into public.users_profiles(id,is_active) values ('00000000-0000-4000-8000-000000000103',true);
insert into public.user_branch_roles(user_id,tenant_id,branch_id,role) values
('00000000-0000-4000-8000-000000000103','00000000-0000-4000-8000-000000000001','00000000-0000-4000-8000-000000000012','manager');
insert into public.shifts(id,tenant_id,branch_id,status,opened_at,metadata)
select '00000000-0000-4000-8000-000000000402',tenant_id,'00000000-0000-4000-8000-000000000012','open',opened_at,metadata
from public.shifts where id='00000000-0000-4000-8000-000000000401';
insert into public.products(id,tenant_id,branch_id,sku,name,price,stock_deduction_mode,sell_unit,metadata)
select '00000000-0000-4000-8000-000000000203',tenant_id,'00000000-0000-4000-8000-000000000012','OPT-SIBLING-001','Sibling QA',price,stock_deduction_mode,sell_unit,metadata
from public.products where id='00000000-0000-4000-8000-000000000201';
select set_config('request.jwt.claim.role','service_role',false);
select * from public.optical_adjust_stock_tx('00000000-0000-4000-8000-000000000001','00000000-0000-4000-8000-000000000012','00000000-0000-4000-8000-000000000103','OPT-SIBLING-001',3,'sibling QA receipt','00000000-0000-4000-8000-000000009903','pos');
-- Mock payment primitive used by the scratch baseline does not populate completion metadata.
insert into public.orders(id,tenant_id,branch_id,status,shift_id,order_type,tax_total,paid_total,payment_completed_at,metadata) values
('00000000-0000-4000-8000-000000007007','00000000-0000-4000-8000-000000000001','00000000-0000-4000-8000-000000000012','queued','00000000-0000-4000-8000-000000000402','takeaway',0,1000,clock_timestamp(),'{"currency_code":"LAK"}'),
('00000000-0000-4000-8000-000000007008','00000000-0000-4000-8000-000000000001','00000000-0000-4000-8000-000000000012','queued','00000000-0000-4000-8000-000000000402','takeaway',0,1000,clock_timestamp(),'{"currency_code":"LAK"}');
insert into public.order_items(tenant_id,branch_id,product_id,order_id,quantity) values
('00000000-0000-4000-8000-000000000001','00000000-0000-4000-8000-000000000012','00000000-0000-4000-8000-000000000203','00000000-0000-4000-8000-000000007007',1),
('00000000-0000-4000-8000-000000000001','00000000-0000-4000-8000-000000000012','00000000-0000-4000-8000-000000000203','00000000-0000-4000-8000-000000007008',1);
insert into public.manager_pin_approvals values
('00000000-0000-4000-8000-000000009904','00000000-0000-4000-8000-000000000001','00000000-0000-4000-8000-000000000012','00000000-0000-4000-8000-000000000103','00000000-0000-4000-8000-000000000103','sales_record_delete','orders','00000000-0000-4000-8000-000000007007',now()+interval '1 hour',null),
('00000000-0000-4000-8000-000000009905','00000000-0000-4000-8000-000000000001','00000000-0000-4000-8000-000000000011','00000000-0000-4000-8000-000000000101','00000000-0000-4000-8000-000000000101','sales_record_delete','orders','00000000-0000-4000-8000-000000007007',now()+interval '1 hour',null);
set role service_role;
select * from public.optical_complete_cash_tender_v1('00000000-0000-4000-8000-000000000001','00000000-0000-4000-8000-000000000012','00000000-0000-4000-8000-000000007007','00000000-0000-4000-8000-000000000103','qa-sibling-tender-001',1000,1500);
do $$
declare
 t uuid:='00000000-0000-4000-8000-000000000001';b uuid:='00000000-0000-4000-8000-000000000012';a uuid:='00000000-0000-4000-8000-000000000103';s uuid:='00000000-0000-4000-8000-000000000402';o uuid:='00000000-0000-4000-8000-000000007007';ap uuid:='00000000-0000-4000-8000-000000009904';
 x record;n integer;q integer;au integer;rv integer;
begin
 select count(*) into n from public.payments;
 select sum(on_hand) into q from public.optical_stock_bins;
 select count(*) into au from public.audit_logs where action='optical_full_cash_reversal_recorded';
 select count(*) into rv from public.optical_cash_reversals;
 for x in select * from (values
 (t,b,s,o,'00000000-0000-4000-8000-000000000101'::uuid,ap,'OPTICAL_REVERSAL_FORBIDDEN'),
 (t,b,s,o,'00000000-0000-4000-8000-000000000102'::uuid,ap,'OPTICAL_REVERSAL_FORBIDDEN'),
 ('00000000-0000-4000-8000-000000000002'::uuid,'00000000-0000-4000-8000-000000000022'::uuid,s,o,'00000000-0000-4000-8000-000000000102'::uuid,ap,'OPTICAL_REVERSAL_ORDER_INVALID'),
 (t,b,'00000000-0000-4000-8000-000000000401'::uuid,o,a,ap,'OPTICAL_REVERSAL_ORDER_INVALID'),
 (t,b,s,'00000000-0000-4000-8000-000000007002'::uuid,a,ap,'OPTICAL_REVERSAL_ORDER_INVALID'),
 (t,b,s,o,a,'00000000-0000-4000-8000-000000009905'::uuid,'OPTICAL_REVERSAL_APPROVAL_INVALID')
 ) v(tenant,branch,shift_id,order_id,actor,approval,err) loop
  begin
   perform public.optical_record_full_cash_reversal_v1(x.tenant,x.branch,x.shift_id,x.order_id,x.actor,x.approval,'qa-sibling-refund-001',1000,'QA return','QA receipt',true,true);
   raise exception 'scope attack accepted';
  exception when others then if sqlerrm<>x.err then raise;end if;end;
 end loop;
 if (select count(*) from public.payments)<>n or (select sum(on_hand) from public.optical_stock_bins)<>q
 or (select count(*) from public.audit_logs where action='optical_full_cash_reversal_recorded')<>au
 or (select count(*) from public.optical_cash_reversals)<>rv
 or exists(select 1 from public.manager_pin_approvals where id in(ap,'00000000-0000-4000-8000-000000009905') and consumed_at is not null) then raise exception 'scope rejection mutated records';end if;
end $$;
reset role;
-- A second-session sale will hold the bin before the sibling reversal starts.
select 'optical_reversal_scope_scratch_passed' as result;
