-- Disposable warehouse extension, never install as a production migration.
do $$begin if current_database()<>'rw_warehouse_test' or inet_server_addr() is null then raise exception 'DISPOSABLE_DATABASE_REQUIRED';end if;end$$;
-- Extend the existing ledger, preserving its original movement constraints.
do $checks$
declare c record;n integer:=0;
begin
 for c in select conname,pg_get_expr(conbin,conrelid) expr from pg_constraint where conrelid='public.rw_warehouse_ledger'::regclass and contype='c' and pg_get_expr(conbin,conrelid) like '%warehouse_receipt%' loop
  execute format('alter table public.rw_warehouse_ledger drop constraint %I',c.conname);
  execute format('alter table public.rw_warehouse_ledger add constraint %I check ((%s) or (event=''count_adjustment'' and transfer_id is null and warehouse_delta<>0 and transit_delta=0 and branch_delta=0 and transit_value_delta=0 and branch_value_delta=0 and ((warehouse_delta>0 and warehouse_value_delta>=0) or (warehouse_delta<0 and warehouse_value_delta<=0))))',c.conname,c.expr);
  n:=n+1;
 end loop;
 if n<>2 then raise exception 'RW_LEDGER_CONSTRAINT_DRIFT';end if;
end $checks$;
-- Count adjustments are not transfer GL events and need a distinct reviewed accounting treatment.
create or replace view public.rw_warehouse_finance_intents_candidate with (security_invoker=true) as
select l.tenant_id,l.id as ledger_id,l.request_id,l.warehouse_id,l.sku,l.transfer_id,t.destination_branch_id,l.event,l.created_at,
 case l.event when 'dispatch' then 'inventory_in_transit' when 'branch_receipt' then 'branch_inventory' else 'warehouse_inventory' end as debit_bucket,
 case l.event when 'dispatch' then 'warehouse_inventory' when 'branch_receipt' then 'inventory_in_transit' else null end as credit_bucket,
 case when l.event='dispatch' then l.transit_value_delta when l.event='branch_receipt' then l.branch_value_delta else l.warehouse_value_delta end as amount_minor,
 case when l.event='warehouse_receipt' then 'source_document_required' when l.warehouse_value_delta=0 and l.transit_value_delta=0 and l.branch_value_delta=0 then 'zero_value' else 'account_mapping_required' end as posting_status
from public.rw_warehouse_ledger l left join public.rw_warehouse_transfers t on t.tenant_id=l.tenant_id and t.id=l.transfer_id where l.event<>'count_adjustment';
create table public.rw_warehouse_count_candidate(
 tenant_id uuid not null,branch_id uuid not null,id uuid not null,warehouse_id uuid not null,sku text not null,
 expected_quantity bigint not null,expected_minor bigint not null,ledger_count bigint not null,counted_quantity bigint not null check(counted_quantity between 0 and 999999999),
 reason text not null check(length(reason) between 3 and 300),prepared_by uuid not null,created_at timestamptz not null default clock_timestamp(),
 primary key(tenant_id,id),foreign key(tenant_id,warehouse_id,sku) references public.rw_warehouse_balances(tenant_id,warehouse_id,sku));
create table public.rw_warehouse_count_decision_candidate(
 tenant_id uuid not null,count_id uuid not null,actor_id uuid not null,decision text not null check(decision in ('approve','reject')),
 quantity_delta bigint not null,value_delta_minor bigint not null,created_at timestamptz not null default clock_timestamp(),
 primary key(tenant_id,count_id),foreign key(tenant_id,count_id) references public.rw_warehouse_count_candidate(tenant_id,id));
alter table public.rw_warehouse_count_candidate enable row level security;
alter table public.rw_warehouse_count_decision_candidate enable row level security;
revoke all on public.rw_warehouse_count_candidate,public.rw_warehouse_count_decision_candidate from public,anon,authenticated,service_role;
grant select,insert on public.rw_warehouse_count_candidate,public.rw_warehouse_count_decision_candidate to service_role;
create index rw_warehouse_count_ledger_candidate_idx on public.rw_warehouse_ledger(tenant_id,warehouse_id,sku,created_at,id);
create function public.rw_warehouse_count_prepare_candidate(t uuid,b uuid,a uuid,p_id uuid,w uuid,p_sku text,p_count bigint,p_reason text,p_expected_qty bigint,p_expected_minor bigint,p_expected_ledger bigint)
returns jsonb language plpgsql security invoker set search_path=pg_catalog,public set lock_timeout='3s' as $f$
declare oldrow public.rw_warehouse_count_candidate%rowtype;bal public.rw_warehouse_balances%rowtype;n bigint;
begin
 perform public.rw_require_procurement_actor_candidate(t,b,a,true);
 if current_database()<>'rw_warehouse_test' or p_id is null or w is null or p_sku is null or length(p_sku) not between 1 and 40 or p_count is null or p_count not between 0 and 999999999 or p_reason is null or length(btrim(p_reason)) not between 3 and 300 or p_expected_qty is null or p_expected_qty<0 or p_expected_minor is null or p_expected_minor<0 or p_expected_ledger is null or p_expected_ledger<0 then raise exception 'RW_COUNT_INVALID';end if;
 perform pg_advisory_xact_lock(hashtextextended(t::text||':'||p_id::text,0));
 select * into oldrow from public.rw_warehouse_count_candidate where tenant_id=t and id=p_id;
 if found then
  if (oldrow.branch_id,oldrow.prepared_by,oldrow.warehouse_id,oldrow.sku,oldrow.counted_quantity,oldrow.reason,oldrow.expected_quantity,oldrow.expected_minor,oldrow.ledger_count) is distinct from (b,a,w,p_sku,p_count,btrim(p_reason),p_expected_qty,p_expected_minor,p_expected_ledger) then raise exception 'REQUEST_CONFLICT';end if;
  return to_jsonb(oldrow)||jsonb_build_object('duplicate',true);
 end if;
 if exists(select 1 from public.rw_warehouse_commands where tenant_id=t and request_id=p_id) then raise exception 'REQUEST_CONFLICT';end if;
 perform 1 from public.rw_warehouses where tenant_id=t and id=w and active for share;
 if not found then raise exception 'WAREHOUSE_NOT_FOUND';end if;
 select * into bal from public.rw_warehouse_balances where tenant_id=t and warehouse_id=w and sku=p_sku for update;
 if not found then raise exception 'SKU_NOT_REGISTERED';end if;
 select count(*) into n from public.rw_warehouse_ledger where tenant_id=t and warehouse_id=w and sku=p_sku;
 if (bal.quantity,bal.carrying_minor,n) is distinct from (p_expected_qty,p_expected_minor,p_expected_ledger) then raise exception 'RW_COUNT_STALE';end if;
 insert into public.rw_warehouse_count_candidate(tenant_id,branch_id,id,warehouse_id,sku,expected_quantity,expected_minor,ledger_count,counted_quantity,reason,prepared_by)
 values(t,b,p_id,w,p_sku,bal.quantity,bal.carrying_minor,n,p_count,btrim(p_reason),a) returning * into oldrow;
 return to_jsonb(oldrow)||jsonb_build_object('duplicate',false);
end $f$;
create function public.rw_warehouse_count_decide_candidate(t uuid,b uuid,a uuid,p_id uuid,p_decision text)
returns jsonb language plpgsql security invoker set search_path=pg_catalog,public set lock_timeout='3s' as $f$
declare q public.rw_warehouse_count_candidate%rowtype;d public.rw_warehouse_count_decision_candidate%rowtype;bal public.rw_warehouse_balances%rowtype;n bigint;delta bigint:=0;cost bigint:=0;result jsonb;
begin
 perform public.rw_require_procurement_actor_candidate(t,b,a,true);
 if current_database()<>'rw_warehouse_test' or p_id is null or p_decision is null or p_decision not in ('approve','reject') then raise exception 'RW_COUNT_INVALID';end if;
 perform pg_advisory_xact_lock(hashtextextended(t::text||':'||p_id::text,0));
 select * into q from public.rw_warehouse_count_candidate where tenant_id=t and branch_id=b and id=p_id;
 if not found then raise exception 'RW_COUNT_NOT_FOUND';end if;
 if q.prepared_by=a then raise exception 'SEPARATE_APPROVER_REQUIRED';end if;
 select * into d from public.rw_warehouse_count_decision_candidate where tenant_id=t and count_id=p_id;
 if found then
  if d.actor_id<>a or d.decision<>p_decision then raise exception 'REQUEST_CONFLICT';end if;
  return to_jsonb(d)||'{"duplicate":true}'::jsonb;
 end if;
 if p_decision='approve' then
  perform 1 from public.rw_warehouses where tenant_id=t and id=q.warehouse_id and active for share;
  if not found then raise exception 'WAREHOUSE_NOT_FOUND';end if;
  select * into bal from public.rw_warehouse_balances where tenant_id=t and warehouse_id=q.warehouse_id and sku=q.sku for update;
  select count(*) into n from public.rw_warehouse_ledger where tenant_id=t and warehouse_id=q.warehouse_id and sku=q.sku;
  if bal.quantity is distinct from q.expected_quantity or bal.carrying_minor is distinct from q.expected_minor or n<>q.ledger_count then raise exception 'RW_COUNT_STALE';end if;
  delta:=q.counted_quantity-bal.quantity;
  if delta>0 and bal.quantity=0 then raise exception 'RW_COUNT_COST_BASIS_REQUIRED';end if;
  if delta<>0 then
   cost:=case when q.counted_quantity=0 then -bal.carrying_minor else sign(delta)*floor(bal.carrying_minor::numeric*abs(delta)/bal.quantity) end;
   if bal.carrying_minor::numeric+cost not between 0 and 99999999999999 then raise exception 'RW_COUNT_VALUE_OVERFLOW';end if;
   result:=jsonb_build_object('countId',p_id,'quantity',q.counted_quantity,'carryingMinor',bal.carrying_minor+cost,'glPosted',false);
   update public.rw_warehouse_balances set quantity=q.counted_quantity,carrying_minor=bal.carrying_minor+cost where tenant_id=t and warehouse_id=q.warehouse_id and sku=q.sku;
   insert into public.rw_warehouse_commands(tenant_id,request_id,actor_id,payload,result) values(t,p_id,a,jsonb_build_object('operation','count_adjustment','branch_id',b,'count_id',p_id),result);
   insert into public.rw_warehouse_ledger(tenant_id,request_id,warehouse_id,sku,event,warehouse_delta,transit_delta,branch_delta,warehouse_value_delta,transit_value_delta,branch_value_delta) values(t,p_id,q.warehouse_id,q.sku,'count_adjustment',delta,0,0,cost,0,0);
  end if;
 end if;
 insert into public.rw_warehouse_count_decision_candidate(tenant_id,count_id,actor_id,decision,quantity_delta,value_delta_minor) values(t,p_id,a,p_decision,delta,cost) returning * into d;
 return to_jsonb(d)||'{"duplicate":false}'::jsonb;
end $f$;
create function public.rw_warehouse_dashboard_candidate(t uuid,b uuid,a uuid,p_warehouse uuid,p_page integer)
returns jsonb language plpgsql stable security invoker set search_path=pg_catalog,public as $f$
declare result jsonb;
begin
 perform public.rw_require_procurement_actor_candidate(t,b,a,true);
 if current_database()<>'rw_warehouse_test' or p_page is null or p_page not between 0 and 9999 then raise exception 'RW_COUNT_INVALID';end if;
 if p_warehouse is not null and not exists(select 1 from public.rw_warehouses where tenant_id=t and id=p_warehouse) then raise exception 'WAREHOUSE_NOT_FOUND';end if;
 if (select count(*) from public.rw_warehouses where tenant_id=t)>100 then raise exception 'RW_WAREHOUSE_LIMIT';end if;
 select jsonb_build_object('checkoutEnabled',false,'glPosted',false,
 'warehouses',coalesce((select jsonb_agg(to_jsonb(x) order by x.code,x.id) from (select w.id,w.code,w.name,w.active,coalesce(sum(z.quantity),0)::text quantity,coalesce(sum(z.carrying_minor),0)::text carrying_minor from public.rw_warehouses w left join public.rw_warehouse_balances z on z.tenant_id=w.tenant_id and z.warehouse_id=w.id where w.tenant_id=t group by w.tenant_id,w.id) x),'[]'),
 'balances',coalesce((select jsonb_agg(to_jsonb(x) order by x.sku) from (select z.sku,z.quantity::text,z.carrying_minor::text,(select count(*)::text from public.rw_warehouse_ledger l where l.tenant_id=z.tenant_id and l.warehouse_id=z.warehouse_id and l.sku=z.sku) as ledger_count from public.rw_warehouse_balances z where z.tenant_id=t and z.warehouse_id=p_warehouse order by z.sku limit 50 offset p_page*50) x),'[]'),
 'movements',coalesce((select jsonb_agg(to_jsonb(x) order by x.created_at desc,x.id) from (select id,sku,event,warehouse_delta::text,transit_delta::text,branch_delta::text,warehouse_value_delta::text,transit_value_delta::text,branch_value_delta::text,created_at from public.rw_warehouse_ledger where tenant_id=t and warehouse_id=p_warehouse order by created_at desc,id limit 50 offset p_page*50) x),'[]'),
 'transitMinor',(select coalesce(sum(l.dispatched_minor-l.received_minor),0)::text from public.rw_warehouse_transfer_lines l join public.rw_warehouse_transfers h on h.tenant_id=l.tenant_id and h.id=l.transfer_id where h.tenant_id=t and (p_warehouse is null or h.warehouse_id=p_warehouse) and h.status in ('in_transit','partially_received')),
 'transfers',coalesce((select jsonb_agg(to_jsonb(x) order by x.created_at desc,x.id) from (select h.id,h.status,h.destination_branch_id,h.created_at,(select coalesce(sum(l.quantity-l.received),0)::text from public.rw_warehouse_transfer_lines l where l.tenant_id=h.tenant_id and l.transfer_id=h.id) remaining from public.rw_warehouse_transfers h where h.tenant_id=t and h.warehouse_id=p_warehouse order by h.created_at desc,h.id limit 50 offset p_page*50) x),'[]'),
 'counts',coalesce((select jsonb_agg(to_jsonb(x) order by x.created_at desc,x.id) from (select q.id,q.sku,q.expected_quantity::text,q.counted_quantity::text,q.reason,q.prepared_by=a as own_count,q.created_at,d.decision,d.quantity_delta::text,d.value_delta_minor::text from public.rw_warehouse_count_candidate q left join public.rw_warehouse_count_decision_candidate d on d.tenant_id=q.tenant_id and d.count_id=q.id where q.tenant_id=t and q.branch_id=b and q.warehouse_id=p_warehouse order by q.created_at desc,q.id limit 50 offset p_page*50) x),'[]')) into result;
 return result;
end $f$;
revoke all on function public.rw_warehouse_count_prepare_candidate(uuid,uuid,uuid,uuid,uuid,text,bigint,text,bigint,bigint,bigint),public.rw_warehouse_count_decide_candidate(uuid,uuid,uuid,uuid,text),public.rw_warehouse_dashboard_candidate(uuid,uuid,uuid,uuid,integer) from public,anon,authenticated,service_role;
grant execute on function public.rw_warehouse_count_prepare_candidate(uuid,uuid,uuid,uuid,uuid,text,bigint,text,bigint,bigint,bigint),public.rw_warehouse_count_decide_candidate(uuid,uuid,uuid,uuid,text),public.rw_warehouse_dashboard_candidate(uuid,uuid,uuid,uuid,integer) to service_role;
