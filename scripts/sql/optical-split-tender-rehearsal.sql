-- SOURCE-ONLY CANDIDATE; isolated rehearsal, NOT an approved migration.
-- Base #658 / 498234b2398837479b92dfec6f8ddd73d07d09cc; exact live RPC definitions read 2026-12-03 ICT.
-- Only identity guard replacement; split tender, settlement and booking replay defects are separate.
-- Requires actual PostgREST role/denial tests and independent review. Do not execute in production.
BEGIN;
DO $preflight$
BEGIN
  IF md5(pg_get_functiondef('public.optical_complete_pos_payment_tx(uuid,uuid,uuid,uuid,jsonb,text)'::regprocedure)) IS DISTINCT FROM '7b2d2200d9cd95ad2a7ba97079a5babd' THEN
    RAISE EXCEPTION 'OPTICAL_RPC_SOURCE_DRIFT: public.optical_complete_pos_payment_tx(uuid,uuid,uuid,uuid,jsonb,text)';
  END IF;
  IF md5(pg_get_functiondef('public.optical_open_with_deposit_due_v1(uuid,uuid,uuid,uuid,uuid,uuid,jsonb,numeric,uuid,uuid,numeric,text,text,uuid,date)'::regprocedure)) IS DISTINCT FROM 'c76631d0666fd167df493e677e07158e' THEN
    RAISE EXCEPTION 'OPTICAL_RPC_SOURCE_DRIFT: public.optical_open_with_deposit_due_v1(uuid,uuid,uuid,uuid,uuid,uuid,jsonb,numeric,uuid,uuid,numeric,text,text,uuid,date)';
  END IF;
  IF has_function_privilege('anon','public.optical_complete_pos_payment_tx(uuid,uuid,uuid,uuid,jsonb,text)','EXECUTE') OR has_function_privilege('authenticated','public.optical_complete_pos_payment_tx(uuid,uuid,uuid,uuid,jsonb,text)','EXECUTE') OR NOT has_function_privilege('service_role','public.optical_complete_pos_payment_tx(uuid,uuid,uuid,uuid,jsonb,text)','EXECUTE') THEN
    RAISE EXCEPTION 'OPTICAL_RPC_ACL_DRIFT: public.optical_complete_pos_payment_tx(uuid,uuid,uuid,uuid,jsonb,text)';
  END IF;
  IF has_function_privilege('anon','public.optical_open_with_deposit_due_v1(uuid,uuid,uuid,uuid,uuid,uuid,jsonb,numeric,uuid,uuid,numeric,text,text,uuid,date)','EXECUTE') OR has_function_privilege('authenticated','public.optical_open_with_deposit_due_v1(uuid,uuid,uuid,uuid,uuid,uuid,jsonb,numeric,uuid,uuid,numeric,text,text,uuid,date)','EXECUTE') OR NOT has_function_privilege('service_role','public.optical_open_with_deposit_due_v1(uuid,uuid,uuid,uuid,uuid,uuid,jsonb,numeric,uuid,uuid,numeric,text,text,uuid,date)','EXECUTE') THEN
    RAISE EXCEPTION 'OPTICAL_RPC_ACL_DRIFT: public.optical_open_with_deposit_due_v1(uuid,uuid,uuid,uuid,uuid,uuid,jsonb,numeric,uuid,uuid,numeric,text,text,uuid,date)';
  END IF;
END;
$preflight$;

-- Original MD5 7b2d2200d9cd95ad2a7ba97079a5babd
CREATE OR REPLACE FUNCTION public.optical_complete_pos_payment_tx(p_tenant_id uuid, p_branch_id uuid, p_order_id uuid, p_received_by uuid, p_payment_lines jsonb, p_request_group_id text DEFAULT NULL::text)
 RETURNS TABLE(payment_group_id text, total_paid numeric, order_status text, duplicate_request boolean)
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'pg_catalog', 'public', 'app'
 SET lock_timeout TO '5s'
AS $function$
declare
 v_order public.orders%rowtype;
 v_role text;
 v_valid integer;
 v_items integer;
 v_ledger integer;
 v_item record;
 v_bin public.optical_stock_bins%rowtype;
 v_payment record;
 v_request text;
begin
 -- Require POS backend service-role identity. End users must call authenticated API.
 if current_setting('role',true) is distinct from 'service_role'
 then raise exception 'OPTICAL_PAYMENT_SERVICE_ROLE_REQUIRED';end if;
 if p_tenant_id is null or p_branch_id is null or p_order_id is null or p_received_by is null
   or p_request_group_id is null or length(btrim(p_request_group_id))<8
 then raise exception 'OPTICAL_PAYMENT_SCOPE_REQUIRED';end if;
 v_request:=btrim(p_request_group_id);
 select r.role::text into v_role from public.user_branch_roles r
 join public.users_profiles u on u.id=r.user_id
 join public.branches b on b.id=r.branch_id and b.tenant_id=r.tenant_id
 where r.user_id=p_received_by and r.tenant_id=p_tenant_id
   and r.branch_id=p_branch_id and u.is_active and u.archived_at is null
   and b.is_active and r.role::text in ('owner','manager','staff')
 limit 1;
 if v_role is null then raise exception 'OPTICAL_PAYMENT_CASHIER_FORBIDDEN';end if;
 select count(*) into v_valid from public.tenant_subscription_contracts c
 join public.subscription_packages pkg on pkg.id=c.package_id
 where c.tenant_id=p_tenant_id and c.status in ('active','trial')
   and (c.ended_at is null or c.ended_at>now());
 if v_valid<>1 then raise exception 'OPTICAL_PAYMENT_CONTRACT_AMBIGUOUS';end if;
 if not exists(select 1 from public.tenant_subscription_contracts c
   join public.subscription_packages pkg on pkg.id=c.package_id
   where c.tenant_id=p_tenant_id and c.status in ('active','trial')
   and (c.ended_at is null or c.ended_at>now()) and lower(pkg.code)='custom'
   and c.metadata->'sales_modes'->>'optical_retail'='true'
   and c.metadata->>'pos_currency_code'='LAK')
 then raise exception 'OPTICAL_PAYMENT_CONTRACT_NOT_LAK';end if;
 select * into v_order from public.orders o
 where o.id=p_order_id and o.tenant_id=p_tenant_id and o.branch_id=p_branch_id
 for update;
 if not found or v_order.status='cancelled' then raise exception 'OPTICAL_PAYMENT_ORDER_INVALID';end if;
 select count(*) into v_items from (
   select oi.product_id from public.order_items oi
   where oi.tenant_id=p_tenant_id and oi.branch_id=p_branch_id and oi.order_id=p_order_id
   group by oi.product_id
 ) i;
 if v_items<1 then raise exception 'OPTICAL_PAYMENT_NO_ITEMS';end if;
 select count(*) into v_ledger from public.optical_pos_sale_stock_ledger l
 where l.tenant_id=p_tenant_id and l.branch_id=p_branch_id and l.order_id=p_order_id;
 if v_ledger>0 and v_ledger<>v_items then raise exception 'OPTICAL_PAYMENT_LEDGER_PARTIAL';end if;
 -- No off-ledger pre-existing completed payment may masquerade as a safe replay.
 if v_ledger=0 and exists(select 1 from public.payments p
    where p.tenant_id=p_tenant_id and p.branch_id=p_branch_id and p.order_id=p_order_id)
 then raise exception 'OPTICAL_PAYMENT_HISTORICAL_RECONCILIATION_REQUIRED';end if;
 -- Validate all products and quantities. No fractional stock or recipe components.
 for v_item in
  select oi.product_id,sum(oi.quantity)::integer as qty
  from public.order_items oi
  where oi.tenant_id=p_tenant_id and oi.branch_id=p_branch_id and oi.order_id=p_order_id
  group by oi.product_id order by oi.product_id
 loop
  if v_item.qty<1 or exists(select 1 from public.order_items oi where
    oi.tenant_id=p_tenant_id and oi.branch_id=p_branch_id and oi.order_id=p_order_id
    and oi.product_id=v_item.product_id and oi.quantity<>trunc(oi.quantity))
  then raise exception 'OPTICAL_PAYMENT_INVALID_ITEM_QUANTITY';end if;
  if not exists(select 1 from public.products p where p.id=v_item.product_id
     and p.tenant_id=p_tenant_id and p.branch_id=p_branch_id
     and p.stock_deduction_mode='unit_only'
     and p.metadata->>'business_mode'='optical_retail'
     and p.metadata->>'currency_code'='LAK' and p.is_active and p.deleted_at is null)
  then raise exception 'OPTICAL_PAYMENT_INVALID_PRODUCT_SCOPE';end if;
  if exists(select 1 from public.recipes r where r.tenant_id=p_tenant_id
    and r.branch_id=p_branch_id and r.product_id=v_item.product_id)
  then raise exception 'OPTICAL_PAYMENT_LEGACY_RECIPE_NOT_ALLOWED';end if;
  select * into v_bin from public.optical_stock_bins b
    where b.tenant_id=p_tenant_id and b.branch_id=p_branch_id
      and b.product_id=v_item.product_id for update;
  if not found then raise exception 'OPTICAL_PAYMENT_STOCK_NOT_RECEIVED';end if;
  if v_ledger=0 and v_bin.on_hand-v_bin.reserved<v_item.qty
  then raise exception 'OPTICAL_PAYMENT_INSUFFICIENT_AVAILABLE_STOCK';end if;
  if v_ledger>0 and not exists(select 1 from public.optical_pos_sale_stock_ledger l
   where l.tenant_id=p_tenant_id and l.branch_id=p_branch_id
   and l.order_id=p_order_id and l.product_id=v_item.product_id
   and l.stock_bin_id=v_bin.id and l.quantity=v_item.qty)
  then raise exception 'OPTICAL_PAYMENT_LEDGER_REPLAY_MISMATCH';end if;
 end loop;
 select * into v_payment from app.complete_pos_payment_tx(
   p_tenant_id,p_branch_id,p_order_id,p_received_by,p_payment_lines,v_request);
 if not found then raise exception 'OPTICAL_PAYMENT_RESULT_EMPTY';end if;
 if v_ledger>0 then
   if v_payment.duplicate_request is distinct from true then
     raise exception 'OPTICAL_PAYMENT_LEDGER_EXISTS_WITH_NEW_PAYMENT';end if;
   return query select v_payment.payment_group_id,v_payment.total_paid,
     v_payment.order_status,true;return;
 end if;
 if v_payment.duplicate_request is true then
   raise exception 'OPTICAL_PAYMENT_REPLAY_WITHOUT_STOCK_LEDGER';end if;
 for v_item in
  select oi.product_id,sum(oi.quantity)::integer as qty
  from public.order_items oi where oi.tenant_id=p_tenant_id
  and oi.branch_id=p_branch_id and oi.order_id=p_order_id
  group by oi.product_id order by oi.product_id
 loop
  select * into v_bin from public.optical_stock_bins b
   where b.tenant_id=p_tenant_id and b.branch_id=p_branch_id
     and b.product_id=v_item.product_id for update;
  update public.optical_stock_bins b set on_hand=b.on_hand-v_item.qty,updated_at=now()
   where b.id=v_bin.id and b.tenant_id=p_tenant_id and b.branch_id=p_branch_id
     and b.on_hand-b.reserved>=v_item.qty;
  if not found then raise exception 'OPTICAL_PAYMENT_STOCK_CONCURRENT_CHANGE';end if;
  insert into public.optical_pos_sale_stock_ledger(
    tenant_id,branch_id,order_id,product_id,stock_bin_id,paid_request_group_id,
    quantity,before_on_hand,after_on_hand,actor_user_id
  )values(p_tenant_id,p_branch_id,p_order_id,v_item.product_id,v_bin.id,
     v_payment.payment_group_id,v_item.qty,v_bin.on_hand,v_bin.on_hand-v_item.qty,p_received_by);
 end loop;
 insert into public.audit_logs(tenant_id,branch_id,actor_user_id,actor_role,
   action,target_table,target_id,metadata)
 values(p_tenant_id,p_branch_id,p_received_by,v_role,'optical_pos_sale_stock_deducted',
   'orders',p_order_id,jsonb_build_object(
   'request_group_id',v_request,'payment_total_lak',v_payment.total_paid,
   'item_count',v_items));
 return query select v_payment.payment_group_id,v_payment.total_paid,
   v_payment.order_status,false;
end;
$function$;

-- Original MD5 c76631d0666fd167df493e677e07158e
CREATE OR REPLACE FUNCTION public.optical_open_with_deposit_due_v1(p_tenant_id uuid, p_branch_id uuid, p_actor uuid, p_shift_id uuid, p_customer_id uuid, p_seller_id uuid, p_items jsonb, p_discount_lak numeric, p_order_request_id uuid, p_payment_request_id uuid, p_amount_lak numeric, p_method text, p_transfer_reference text, p_verified_by uuid, p_due_date date)
 RETURNS TABLE(work_order_id uuid, payment_id uuid, paid_total numeric, remaining_amount numeric, duplicate_request boolean)
 LANGUAGE plpgsql
 SET search_path TO 'pg_catalog', 'public', 'app'
AS $function$
declare v record;v_due timestamptz;v_original_due timestamptz;
begin
 if current_user is distinct from 'service_role'
 then raise exception 'OPTICAL_DEPOSIT_SERVICE_ROLE_REQUIRED' using errcode='42501';end if;
 if p_due_date is null or p_due_date<(now() at time zone 'Asia/Bangkok')::date
    or p_due_date>(now() at time zone 'Asia/Bangkok')::date+1825
 then raise exception 'OPTICAL_DUE_DATE_INVALID' using errcode='22023';end if;
 v_due:=(p_due_date::timestamp + interval '12 hours') at time zone 'Asia/Bangkok';
 -- The existing atomic financial transaction and its stock/idempotency locks
 -- are the single source of truth; failure to persist due date rolls back all.
 select * into strict v from public.optical_open_with_deposit_tx(
  p_tenant_id,p_branch_id,p_actor,p_shift_id,p_customer_id,p_seller_id,p_items,
  p_discount_lak,p_order_request_id,p_payment_request_id,p_amount_lak,p_method,
  p_transfer_reference,p_verified_by
 );
 select w.due_at into v_original_due from public.optical_work_orders w
 where w.id=v.work_order_id and w.tenant_id=p_tenant_id and w.branch_id=p_branch_id for update;
 if v.duplicate_request then
   if v_original_due is distinct from v_due then
      raise exception 'OPTICAL_DUE_DATE_IDEMPOTENCY_CONFLICT' using errcode='22023';
   end if;
 else
   update public.optical_work_orders w set due_at=v_due,updated_at=now()
   where w.id=v.work_order_id and w.tenant_id=p_tenant_id and w.branch_id=p_branch_id;
   if not found then raise exception 'OPTICAL_DUE_DATE_ORDER_NOT_FOUND';end if;
 end if;
 return query select v.work_order_id::uuid,v.payment_id::uuid,
   v.paid_total::numeric,v.remaining_amount::numeric,v.duplicate_request::boolean;
end;$function$;

DO $postflight$
BEGIN
  IF has_function_privilege('anon','public.optical_complete_pos_payment_tx(uuid,uuid,uuid,uuid,jsonb,text)','EXECUTE') OR has_function_privilege('authenticated','public.optical_complete_pos_payment_tx(uuid,uuid,uuid,uuid,jsonb,text)','EXECUTE') OR NOT has_function_privilege('service_role','public.optical_complete_pos_payment_tx(uuid,uuid,uuid,uuid,jsonb,text)','EXECUTE') THEN
    RAISE EXCEPTION 'OPTICAL_RPC_ACL_DRIFT: public.optical_complete_pos_payment_tx(uuid,uuid,uuid,uuid,jsonb,text)';
  END IF;
  IF has_function_privilege('anon','public.optical_open_with_deposit_due_v1(uuid,uuid,uuid,uuid,uuid,uuid,jsonb,numeric,uuid,uuid,numeric,text,text,uuid,date)','EXECUTE') OR has_function_privilege('authenticated','public.optical_open_with_deposit_due_v1(uuid,uuid,uuid,uuid,uuid,uuid,jsonb,numeric,uuid,uuid,numeric,text,text,uuid,date)','EXECUTE') OR NOT has_function_privilege('service_role','public.optical_open_with_deposit_due_v1(uuid,uuid,uuid,uuid,uuid,uuid,jsonb,numeric,uuid,uuid,numeric,text,text,uuid,date)','EXECUTE') THEN
    RAISE EXCEPTION 'OPTICAL_RPC_ACL_DRIFT: public.optical_open_with_deposit_due_v1(uuid,uuid,uuid,uuid,uuid,uuid,jsonb,numeric,uuid,uuid,numeric,text,text,uuid,date)';
  END IF;
END;
$postflight$;
-- Deliberately rollback: this candidate is a rehearsal, not a deployment.

-- REHEARSAL ONLY: proposed shared payments index extension.
-- NOT an approved migration. Requires explicit schema scope approval, writer/
-- index inference audit, full cross-package regression and settlement integration.
-- Execute only with the synthetic PostgreSQL fixture, inside the role rehearsal
-- transaction; never apply against Production.
DO $preflight$
BEGIN
 if pg_get_indexdef('public.idx_payments_tenant_branch_order_request_group'::regclass)
   <> 'CREATE UNIQUE INDEX idx_payments_tenant_branch_order_request_group ON public.payments USING btree (tenant_id, branch_id, order_id, request_group_id) WHERE (request_group_id IS NOT NULL)'
 then raise exception 'OPTICAL_SPLIT_INDEX_DRIFT';end if;
 if md5(pg_get_functiondef('app.complete_pos_payment_tx(uuid,uuid,uuid,uuid,jsonb,text)'::regprocedure))
   is distinct from '97d294cd48f4fd3c8038a9542f34619e'
 then raise exception 'SHARED_PAYMENT_SOURCE_DRIFT';end if;
END;$preflight$;

-- Ordinary payments and the first (cash) leg retain the original four-column
-- uniqueness. The additional slot is reserved for the bank-transfer leg.
alter table public.payments add column optical_split_secondary boolean not null default false;
alter table public.payments add constraint optical_split_secondary_shape_check check (
 not optical_split_secondary or (method::text='bank_transfer' and request_group_id is not null)
);
create unique index idx_payments_request_group_primary_rehearsal
 on public.payments(tenant_id,branch_id,order_id,request_group_id)
 where request_group_id is not null and not optical_split_secondary;
create unique index idx_payments_request_group_optical_secondary_rehearsal
 on public.payments(tenant_id,branch_id,order_id,request_group_id)
 where request_group_id is not null and optical_split_secondary;
drop index public.idx_payments_tenant_branch_order_request_group;
alter index public.idx_payments_request_group_primary_rehearsal rename to idx_payments_tenant_branch_order_request_group;

-- Marked inserts can only originate from the owner-context Optical wrapper
-- called under the service-role context; ordinary API writers cannot opt in.
create function app.optical_split_marker_guard_v1()
returns trigger language plpgsql set search_path=pg_catalog,public,app,pg_temp
as $guard$
begin
 if tg_op='INSERT' then
   if new.optical_split_secondary then
     if current_user is distinct from 'postgres' or current_setting('role',true) is distinct from 'service_role'
       then raise exception 'OPTICAL_SPLIT_MARKER_FORBIDDEN' using errcode='42501';end if;
     if not exists(select 1 from public.payments p
       where p.tenant_id=new.tenant_id and p.branch_id=new.branch_id and p.order_id=new.order_id
       and p.request_group_id=new.request_group_id and not p.optical_split_secondary
       and p.method::text='cash')
       then raise exception 'OPTICAL_SPLIT_PRIMARY_REQUIRED';end if;
   end if;
   return new;
 end if;
 if tg_op='DELETE' then
   if old.optical_split_secondary or (old.request_group_id is not null and exists(
      select 1 from public.payments p where p.tenant_id=old.tenant_id and p.branch_id=old.branch_id
      and p.order_id=old.order_id and p.request_group_id=old.request_group_id and p.optical_split_secondary))
     then raise exception 'OPTICAL_SPLIT_EVIDENCE_IMMUTABLE';end if;
   return old;
 end if;
 if new.optical_split_secondary is distinct from old.optical_split_secondary then
   raise exception 'OPTICAL_SPLIT_MARKER_IMMUTABLE';
 end if;
 if (old.optical_split_secondary or (old.request_group_id is not null and exists(
      select 1 from public.payments p where p.tenant_id=old.tenant_id and p.branch_id=old.branch_id
      and p.order_id=old.order_id and p.request_group_id=old.request_group_id and p.optical_split_secondary)))
    and (new.id,new.tenant_id,new.branch_id,new.order_id,new.method,new.amount,new.reference_no,new.received_by,new.request_group_id)
       is distinct from (old.id,old.tenant_id,old.branch_id,old.order_id,old.method,old.amount,old.reference_no,old.received_by,old.request_group_id)
 then raise exception 'OPTICAL_SPLIT_EVIDENCE_IMMUTABLE';end if;
 return new;
end;$guard$;
revoke all on function app.optical_split_marker_guard_v1() from public,anon,authenticated,service_role;
create trigger optical_split_marker_guard_v1 before insert or delete or update of
 id,tenant_id,branch_id,order_id,method,amount,reference_no,received_by,request_group_id,optical_split_secondary
 on public.payments for each row execute function app.optical_split_marker_guard_v1();

-- Internal split-only settlement, reached from the existing Optical wrapper
-- after its entitlement, actor, product, bin and ledger checks. Do not expose
-- this routine through PostgREST. It deliberately never calls recipe deduction.
create function app.optical_complete_split_tender_v1(p_tenant_id uuid,p_branch_id uuid,p_order_id uuid,
 p_received_by uuid,p_payment_lines jsonb,p_request_group_id text)
returns table(payment_group_id text,total_paid numeric,order_status text,duplicate_request boolean)
language plpgsql set search_path=pg_catalog,public,app,pg_temp
as $split$
declare
 o public.orders%rowtype; line jsonb; method_name text; amount_lak numeric;
 cash_lak numeric; bank_lak numeric; cash_ref text; bank_ref text; item_total numeric;
 due_lak numeric; count_paid integer; count_match integer;
begin
 if current_user is distinct from 'postgres' or current_setting('role',true) is distinct from 'service_role'
   then raise exception 'OPTICAL_SPLIT_INTERNAL_ONLY' using errcode='42501';end if;
 if jsonb_typeof(p_payment_lines) is distinct from 'array' or jsonb_array_length(p_payment_lines)<>2
   then raise exception 'OPTICAL_SPLIT_TWO_LINES_REQUIRED';end if;
 if p_request_group_id is null or length(btrim(p_request_group_id))<8
   then raise exception 'OPTICAL_SPLIT_REQUEST_REQUIRED';end if;
 for line in select value from jsonb_array_elements(p_payment_lines) loop
   if jsonb_typeof(line) is distinct from 'object' or jsonb_typeof(line->'amount') is distinct from 'number'
     then raise exception 'OPTICAL_SPLIT_INVALID_AMOUNT';end if;
   method_name:=line->>'method'; amount_lak:=(line->>'amount')::numeric;
   if amount_lak<=0 or amount_lak<>trunc(amount_lak) or amount_lak>9999999999
     then raise exception 'OPTICAL_SPLIT_INVALID_AMOUNT';end if;
   if method_name='cash' and cash_lak is null then cash_lak:=amount_lak;cash_ref:=nullif(line->>'reference_no','');
   elsif method_name='bank_transfer' and bank_lak is null then bank_lak:=amount_lak;bank_ref:=nullif(line->>'reference_no','');
   else raise exception 'OPTICAL_SPLIT_INVALID_METHODS';end if;
 end loop;
 if cash_lak is null or bank_lak is null then raise exception 'OPTICAL_SPLIT_INVALID_METHODS';end if;
 select * into o from public.orders x where x.id=p_order_id and x.tenant_id=p_tenant_id
   and x.branch_id=p_branch_id for update;
 if not found or o.order_type::text is distinct from 'takeaway' or o.channel::text is distinct from 'walk_home'
   then raise exception 'OPTICAL_SPLIT_ORDER_SCOPE_INVALID';end if;
 -- Narrow rehearsal: direct LAK sales only, no GP/tax/delivery/KDS.
 if coalesce(o.gp_amount,0)<>0 or coalesce(o.tax_total,0)<>0
   then raise exception 'OPTICAL_SPLIT_UNSUPPORTED_TOTALS';end if;
 select sum(i.line_total) into item_total from public.order_items i
 where i.tenant_id=p_tenant_id and i.branch_id=p_branch_id and i.order_id=p_order_id and i.quantity>0;
 due_lak:=o.grand_total;
 if due_lak is null or due_lak<=0 or due_lak<>trunc(due_lak)
   or o.subtotal is null or o.discount_amount is null or o.discount_amount<0
   or item_total is distinct from o.subtotal or o.total_amount is distinct from due_lak
   or (o.subtotal-o.discount_amount) is distinct from due_lak
   or cash_lak+bank_lak is distinct from due_lak then raise exception 'PAYMENT_TOTAL_MISMATCH';end if;
 select count(*),count(*) filter(where p.request_group_id=p_request_group_id and p.received_by=p_received_by and (
    (not p.optical_split_secondary and p.method::text='cash' and p.amount=cash_lak and p.reference_no is not distinct from cash_ref)
    or (p.optical_split_secondary and p.method::text='bank_transfer' and p.amount=bank_lak and p.reference_no is not distinct from bank_ref)))
 into count_paid,count_match from public.payments p where p.tenant_id=p_tenant_id and p.branch_id=p_branch_id and p.order_id=p_order_id;
 if count_paid>0 then
   if count_paid<>2 or count_match<>2 or o.status::text is distinct from 'completed' or o.paid_total is distinct from due_lak
     then raise exception 'OPTICAL_SPLIT_REPLAY_CONFLICT';end if;
   return query select p_request_group_id,due_lak,'completed'::text,true;return;
 end if;
 if o.status::text is distinct from 'queued' or coalesce(o.paid_total,0)<>0
   then raise exception 'OPTICAL_SPLIT_ORDER_NOT_PAYABLE';end if;
 insert into public.payments(tenant_id,branch_id,order_id,method,amount,reference_no,received_by,request_group_id,optical_split_secondary)
 values(p_tenant_id,p_branch_id,p_order_id,'cash',cash_lak,cash_ref,p_received_by,p_request_group_id,false);
 insert into public.payments(tenant_id,branch_id,order_id,method,amount,reference_no,received_by,request_group_id,optical_split_secondary)
 values(p_tenant_id,p_branch_id,p_order_id,'bank_transfer',bank_lak,bank_ref,p_received_by,p_request_group_id,true);
 update public.orders x set status='completed',paid_total=due_lak,payment_completed_at=now(),payment_completed_by=p_received_by
 where x.id=p_order_id and x.tenant_id=p_tenant_id and x.branch_id=p_branch_id and x.status='queued';
 if not found then raise exception 'OPTICAL_SPLIT_ORDER_NOT_PAYABLE';end if;
 return query select p_request_group_id,due_lak,'completed'::text,false;
end;$split$;
revoke all on function app.optical_complete_split_tender_v1(uuid,uuid,uuid,uuid,jsonb,text) from public,anon,authenticated,service_role;

CREATE OR REPLACE FUNCTION public.optical_complete_pos_payment_tx(p_tenant_id uuid, p_branch_id uuid, p_order_id uuid, p_received_by uuid, p_payment_lines jsonb, p_request_group_id text DEFAULT NULL::text)
 RETURNS TABLE(payment_group_id text, total_paid numeric, order_status text, duplicate_request boolean)
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'pg_catalog', 'public', 'app'
 SET lock_timeout TO '5s'
AS $function$
declare
 v_order public.orders%rowtype;
 v_role text;
 v_valid integer;
 v_items integer;
 v_ledger integer;
 v_item record;
 v_bin public.optical_stock_bins%rowtype;
 v_payment record;
 v_request text;
begin
 -- Require POS backend service-role identity. End users must call authenticated API.
 if current_setting('role',true) is distinct from 'service_role'
 then raise exception 'OPTICAL_PAYMENT_SERVICE_ROLE_REQUIRED';end if;
 if p_tenant_id is null or p_branch_id is null or p_order_id is null or p_received_by is null
   or p_request_group_id is null or length(btrim(p_request_group_id))<8
 then raise exception 'OPTICAL_PAYMENT_SCOPE_REQUIRED';end if;
 v_request:=btrim(p_request_group_id);
 select r.role::text into v_role from public.user_branch_roles r
 join public.users_profiles u on u.id=r.user_id
 join public.branches b on b.id=r.branch_id and b.tenant_id=r.tenant_id
 where r.user_id=p_received_by and r.tenant_id=p_tenant_id
   and r.branch_id=p_branch_id and u.is_active and u.archived_at is null
   and b.is_active and r.role::text in ('owner','manager','staff')
 limit 1;
 if v_role is null then raise exception 'OPTICAL_PAYMENT_CASHIER_FORBIDDEN';end if;
 select count(*) into v_valid from public.tenant_subscription_contracts c
 join public.subscription_packages pkg on pkg.id=c.package_id
 where c.tenant_id=p_tenant_id and c.status in ('active','trial')
   and (c.ended_at is null or c.ended_at>now());
 if v_valid<>1 then raise exception 'OPTICAL_PAYMENT_CONTRACT_AMBIGUOUS';end if;
 if not exists(select 1 from public.tenant_subscription_contracts c
   join public.subscription_packages pkg on pkg.id=c.package_id
   where c.tenant_id=p_tenant_id and c.status in ('active','trial')
   and (c.ended_at is null or c.ended_at>now()) and lower(pkg.code)='custom'
   and c.metadata->'sales_modes'->>'optical_retail'='true'
   and c.metadata->>'pos_currency_code'='LAK')
 then raise exception 'OPTICAL_PAYMENT_CONTRACT_NOT_LAK';end if;
 select * into v_order from public.orders o
 where o.id=p_order_id and o.tenant_id=p_tenant_id and o.branch_id=p_branch_id
 for update;
 if not found or v_order.status='cancelled' then raise exception 'OPTICAL_PAYMENT_ORDER_INVALID';end if;
 select count(*) into v_items from (
   select oi.product_id from public.order_items oi
   where oi.tenant_id=p_tenant_id and oi.branch_id=p_branch_id and oi.order_id=p_order_id
   group by oi.product_id
 ) i;
 if v_items<1 then raise exception 'OPTICAL_PAYMENT_NO_ITEMS';end if;
 select count(*) into v_ledger from public.optical_pos_sale_stock_ledger l
 where l.tenant_id=p_tenant_id and l.branch_id=p_branch_id and l.order_id=p_order_id;
 if v_ledger>0 and v_ledger<>v_items then raise exception 'OPTICAL_PAYMENT_LEDGER_PARTIAL';end if;
 -- No off-ledger pre-existing completed payment may masquerade as a safe replay.
 if v_ledger=0 and exists(select 1 from public.payments p
    where p.tenant_id=p_tenant_id and p.branch_id=p_branch_id and p.order_id=p_order_id)
 then raise exception 'OPTICAL_PAYMENT_HISTORICAL_RECONCILIATION_REQUIRED';end if;
 -- Validate all products and quantities. No fractional stock or recipe components.
 for v_item in
  select oi.product_id,sum(oi.quantity)::integer as qty
  from public.order_items oi
  where oi.tenant_id=p_tenant_id and oi.branch_id=p_branch_id and oi.order_id=p_order_id
  group by oi.product_id order by oi.product_id
 loop
  if v_item.qty<1 or exists(select 1 from public.order_items oi where
    oi.tenant_id=p_tenant_id and oi.branch_id=p_branch_id and oi.order_id=p_order_id
    and oi.product_id=v_item.product_id and oi.quantity<>trunc(oi.quantity))
  then raise exception 'OPTICAL_PAYMENT_INVALID_ITEM_QUANTITY';end if;
  if not exists(select 1 from public.products p where p.id=v_item.product_id
     and p.tenant_id=p_tenant_id and p.branch_id=p_branch_id
     and p.stock_deduction_mode='unit_only'
     and p.metadata->>'business_mode'='optical_retail'
     and p.metadata->>'currency_code'='LAK' and p.is_active and p.deleted_at is null)
  then raise exception 'OPTICAL_PAYMENT_INVALID_PRODUCT_SCOPE';end if;
  if exists(select 1 from public.recipes r where r.tenant_id=p_tenant_id
    and r.branch_id=p_branch_id and r.product_id=v_item.product_id)
  then raise exception 'OPTICAL_PAYMENT_LEGACY_RECIPE_NOT_ALLOWED';end if;
  select * into v_bin from public.optical_stock_bins b
    where b.tenant_id=p_tenant_id and b.branch_id=p_branch_id
      and b.product_id=v_item.product_id for update;
  if not found then raise exception 'OPTICAL_PAYMENT_STOCK_NOT_RECEIVED';end if;
  if v_ledger=0 and v_bin.on_hand-v_bin.reserved<v_item.qty
  then raise exception 'OPTICAL_PAYMENT_INSUFFICIENT_AVAILABLE_STOCK';end if;
  if v_ledger>0 and not exists(select 1 from public.optical_pos_sale_stock_ledger l
   where l.tenant_id=p_tenant_id and l.branch_id=p_branch_id
   and l.order_id=p_order_id and l.product_id=v_item.product_id
   and l.stock_bin_id=v_bin.id and l.quantity=v_item.qty)
  then raise exception 'OPTICAL_PAYMENT_LEDGER_REPLAY_MISMATCH';end if;
 end loop;
 if jsonb_typeof(p_payment_lines)='array' and jsonb_array_length(p_payment_lines)=2 then
   select * into v_payment from app.optical_complete_split_tender_v1(
     p_tenant_id,p_branch_id,p_order_id,p_received_by,p_payment_lines,v_request);
 else
   if exists(select 1 from public.payments p where p.tenant_id=p_tenant_id and p.branch_id=p_branch_id
     and p.order_id=p_order_id and p.optical_split_secondary)
   then raise exception 'OPTICAL_SPLIT_REPLAY_CONFLICT';end if;
   select * into v_payment from app.complete_pos_payment_tx(
     p_tenant_id,p_branch_id,p_order_id,p_received_by,p_payment_lines,v_request);
 end if;
 if not found then raise exception 'OPTICAL_PAYMENT_RESULT_EMPTY';end if;
 if v_ledger>0 then
   if v_payment.duplicate_request is distinct from true then
     raise exception 'OPTICAL_PAYMENT_LEDGER_EXISTS_WITH_NEW_PAYMENT';end if;
   return query select v_payment.payment_group_id,v_payment.total_paid,
     v_payment.order_status,true;return;
 end if;
 if v_payment.duplicate_request is true then
   raise exception 'OPTICAL_PAYMENT_REPLAY_WITHOUT_STOCK_LEDGER';end if;
 for v_item in
  select oi.product_id,sum(oi.quantity)::integer as qty
  from public.order_items oi where oi.tenant_id=p_tenant_id
  and oi.branch_id=p_branch_id and oi.order_id=p_order_id
  group by oi.product_id order by oi.product_id
 loop
  select * into v_bin from public.optical_stock_bins b
   where b.tenant_id=p_tenant_id and b.branch_id=p_branch_id
     and b.product_id=v_item.product_id for update;
  update public.optical_stock_bins b set on_hand=b.on_hand-v_item.qty,updated_at=now()
   where b.id=v_bin.id and b.tenant_id=p_tenant_id and b.branch_id=p_branch_id
     and b.on_hand-b.reserved>=v_item.qty;
  if not found then raise exception 'OPTICAL_PAYMENT_STOCK_CONCURRENT_CHANGE';end if;
  insert into public.optical_pos_sale_stock_ledger(
    tenant_id,branch_id,order_id,product_id,stock_bin_id,paid_request_group_id,
    quantity,before_on_hand,after_on_hand,actor_user_id
  )values(p_tenant_id,p_branch_id,p_order_id,v_item.product_id,v_bin.id,
     v_payment.payment_group_id,v_item.qty,v_bin.on_hand,v_bin.on_hand-v_item.qty,p_received_by);
 end loop;
 insert into public.audit_logs(tenant_id,branch_id,actor_user_id,actor_role,
   action,target_table,target_id,metadata)
 values(p_tenant_id,p_branch_id,p_received_by,v_role,'optical_pos_sale_stock_deducted',
   'orders',p_order_id,jsonb_build_object(
   'request_group_id',v_request,'payment_total_lak',v_payment.total_paid,
   'item_count',v_items));
 return query select v_payment.payment_group_id,v_payment.total_paid,
   v_payment.order_status,false;
end;
$function$;
ROLLBACK;
