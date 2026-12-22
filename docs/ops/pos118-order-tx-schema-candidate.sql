-- REVIEW/REHEARSAL ONLY. Do not install on PRIMARY.
-- Candidate narrower than full cashier integration: configured and unconfigured recipe lines,
-- dine-in/takeaway only, tax-disabled branch, unpaid cancellation only.
-- No shared order RPC replacement; exact, scoped one-use catalog trigger extension.
begin;
create table app.pos118_order_line_permits_v1(
 tx_id bigint not null, order_id uuid not null, item_id uuid not null,
 product_id uuid not null, quantity numeric not null, unit_price numeric not null,
 snapshot jsonb not null, primary key(tx_id,order_id,item_id)
);
alter table app.pos118_order_line_permits_v1 enable row level security;
revoke all on app.pos118_order_line_permits_v1 from public,anon,authenticated,service_role;
grant select,insert,delete on app.pos118_order_line_permits_v1 to service_role;

-- Transaction-local lifecycle permit for immutable POS118 orders. A service
-- role legacy handler/provider callback cannot alter a candidate's financial
-- state or payment rows unless the scoped adapter explicitly authorizes it.
create table app.pos118_lifecycle_permits_v1(
 tx_id bigint not null, order_id uuid not null,
 action text not null check(action in ('cash','transfer','void')),
 actor_id uuid not null, request_group text, amount numeric, reference_no text,
 primary key(tx_id,order_id),
 check((action='cash' and request_group is not null and amount>0 and reference_no is null)
    or (action='transfer' and request_group is not null and amount is not null and amount>0 and reference_no is not null and reference_no ~ '^[A-Z0-9]{4,100}$')
    or (action='void' and request_group is null and amount is null and reference_no is null))
);
alter table app.pos118_lifecycle_permits_v1 enable row level security;
revoke all on app.pos118_lifecycle_permits_v1 from public,anon,authenticated,service_role;
grant select,insert,delete on app.pos118_lifecycle_permits_v1 to service_role;

create function app.pos118_guard_financial_state_v1() returns trigger
language plpgsql security invoker set search_path=pg_catalog,public,app as $fn$
declare permit record;
begin
 if old.tenant_id='81c69db0-930a-4312-9319-80fcf61b4449'::uuid
   and old.branch_id='98845064-c288-42ad-bf7c-80185e40c90b'::uuid and old.metadata ? 'pos118_order_v1' then
   -- Canonical RPCs run SECURITY DEFINER; identity is bound by the
   -- transaction-local permit rather than current_user inside their triggers.
   select * into permit from app.pos118_lifecycle_permits_v1 q where q.tx_id=txid_current() and q.order_id=old.id;
   if not found then raise exception 'POS118_LIFECYCLE_PERMIT_REQUIRED'; end if;
   if permit.action in ('cash','transfer') and (new.status::text is distinct from 'completed'
      or new.paid_total is distinct from permit.amount or new.payment_completed_at is null
      or new.payment_completed_by is distinct from permit.actor_id)
   then raise exception 'POS118_LIFECYCLE_PERMIT_MISMATCH'; end if;
   if permit.action='transfer' and (coalesce(new.cash_received,0)<>0 or coalesce(new.change_amount,0)<>0)
   then raise exception 'POS118_LIFECYCLE_PERMIT_MISMATCH'; end if;
   if permit.action='void' and (new.status::text is distinct from 'cancelled' or coalesce(new.paid_total,0)<>0
      or new.payment_completed_at is not null or new.payment_completed_by is not null)
   then raise exception 'POS118_LIFECYCLE_PERMIT_MISMATCH'; end if;
 end if;
 return new;
end;
$fn$;
revoke all on function app.pos118_guard_financial_state_v1() from public,anon,authenticated,service_role;
grant execute on function app.pos118_guard_financial_state_v1() to service_role;
-- UPDATE OF also rejects no-op legacy payment retries before they can claim
-- success and emit a second receipt; unrelated metadata/print updates survive.
create trigger trg_pos118_guard_financial_state_v1
before update of status,paid_total,payment_completed_at,payment_completed_by,cash_received,change_amount,cancelled_by,cancelled_reason
on public.orders for each row execute function app.pos118_guard_financial_state_v1();

create function app.pos118_guard_scoped_payment_v1() returns trigger
language plpgsql security invoker set search_path=pg_catalog,public,app as $fn$
declare protected_order boolean; permit record;
begin
 if tg_op<>'INSERT' then
  if old.tenant_id='81c69db0-930a-4312-9319-80fcf61b4449'::uuid
   and old.branch_id='98845064-c288-42ad-bf7c-80185e40c90b'::uuid then
   select true into protected_order from public.orders o where o.id=old.order_id and o.tenant_id=old.tenant_id
      and o.branch_id=old.branch_id and o.metadata ? 'pos118_order_v1' for update;
   if protected_order is true then raise exception 'POS118_PAYMENT_IMMUTABLE'; end if;
  end if;
 end if;
 if tg_op<>'DELETE' then
  if new.tenant_id='81c69db0-930a-4312-9319-80fcf61b4449'::uuid
   and new.branch_id='98845064-c288-42ad-bf7c-80185e40c90b'::uuid then
   select true into protected_order from public.orders o where o.id=new.order_id and o.tenant_id=new.tenant_id
      and o.branch_id=new.branch_id and o.metadata ? 'pos118_order_v1' for update;
   if protected_order is true then
     if tg_op<>'INSERT' then raise exception 'POS118_PAYMENT_PERMIT_REQUIRED'; end if;
     select * into permit from app.pos118_lifecycle_permits_v1 q
       where q.tx_id=txid_current() and q.order_id=new.order_id and q.action in ('cash','transfer');
     if not found or new.method::text is distinct from (case when permit.action='cash' then 'cash' else 'bank_transfer' end)
       or (permit.action='transfer' and (new.reference_no is distinct from permit.reference_no or new.status::text is distinct from 'paid'))
       or new.request_group_id is distinct from permit.request_group or new.amount is distinct from permit.amount
       or new.received_by is distinct from permit.actor_id then raise exception 'POS118_PAYMENT_PERMIT_REQUIRED'; end if;
     if exists(select 1 from public.payments p where p.tenant_id=new.tenant_id and p.branch_id=new.branch_id
       and p.order_id=new.order_id) then raise exception 'POS118_PAYMENT_ALREADY_EXISTS'; end if;
   end if;
  end if;
 end if;
 if tg_op='DELETE' then return old; end if; return new;
end;
$fn$;
revoke all on function app.pos118_guard_scoped_payment_v1() from public,anon,authenticated,service_role;
grant execute on function app.pos118_guard_scoped_payment_v1() to service_role;
-- Alphabetically after the refunded-payment guard; both lock the same order.
create trigger trg_pos118_guard_scoped_payment_v1 before insert or update or delete on public.payments
for each row execute function app.pos118_guard_scoped_payment_v1();

-- Preserve every byte of the current shared guard body outside the inserted branch.
-- Abort on schema drift. No generic price exception, no disabled trigger, no user GUC.
do $install$
declare original text; patched text; anchor text:=E'  if v_order_type <> \'delivery_manual\'::public.order_type then\n';
begin
 original:=pg_get_functiondef('app.enforce_non_delivery_catalog_unit_price()'::regprocedure);
 if md5(original)<>'a5bcd4a97e6d2dc632205fe62608c595'
   or length(original)-length(replace(original,anchor,''))<>length(anchor) then
   raise exception 'POS118_CATALOG_TRIGGER_BASELINE_DRIFT';
 end if;
 patched:=replace(original,anchor,$insert$
  if new.tenant_id='81c69db0-930a-4312-9319-80fcf61b4449'::uuid
     and new.branch_id='98845064-c288-42ad-bf7c-80185e40c90b'::uuid
     and coalesce(new.metadata,'{}'::jsonb) ? 'pos118_line_v1' then
    if tg_op<>'INSERT' or current_user<>'service_role' then
      raise exception 'POS118_LINE_PERMIT_REQUIRED';
    end if;
    delete from app.pos118_order_line_permits_v1 q
    where q.tx_id=txid_current() and q.order_id=new.order_id and q.item_id=new.id
      and q.product_id=new.product_id and q.quantity=new.quantity and q.unit_price=new.unit_price
      and q.snapshot=new.metadata->'pos118_line_v1'
      and exists(select 1 from public.orders o where o.id=new.order_id
        and o.tenant_id=new.tenant_id and o.branch_id=new.branch_id and o.device_code='POS-118'
        and o.metadata ? 'pos118_order_v1' and o.order_type in ('dine_in','takeaway'));
    if not found then raise exception 'POS118_LINE_PERMIT_REQUIRED'; end if;
    new.line_total:=round(new.unit_price*new.quantity,2);
    return new;
  end if;
$insert$||anchor);
 execute patched;
end;
$install$;

-- Once stamped, no legacy line append/replacement may alter the stock snapshot.
-- Future revision RPC requires a separate versioned, ledger-reconciled design.
create function app.pos118_guard_order_items_v1() returns trigger
language plpgsql security invoker set search_path=pg_catalog,public,app as $fn$
declare protected boolean;
begin
 if tg_op='INSERT' then
   if new.tenant_id='81c69db0-930a-4312-9319-80fcf61b4449'::uuid
      and new.branch_id='98845064-c288-42ad-bf7c-80185e40c90b'::uuid
      and exists(select 1 from public.orders o where o.id=new.order_id and o.tenant_id=new.tenant_id
        and o.branch_id=new.branch_id and o.metadata ? 'pos118_order_v1')
      and not (new.metadata ? 'pos118_line_v1') then raise exception 'POS118_ATOMIC_APPEND_REQUIRED'; end if;
   return new;
 end if;
 if tg_op='UPDATE' and new.tenant_id='81c69db0-930a-4312-9319-80fcf61b4449'::uuid
   and new.branch_id='98845064-c288-42ad-bf7c-80185e40c90b'::uuid
   and exists(select 1 from public.orders o where o.id=new.order_id and o.tenant_id=new.tenant_id
    and o.branch_id=new.branch_id and o.metadata ? 'pos118_order_v1') then raise exception 'POS118_ATOMIC_REVISION_REQUIRED'; end if;
 if old.tenant_id<>'81c69db0-930a-4312-9319-80fcf61b4449'::uuid or old.branch_id<>'98845064-c288-42ad-bf7c-80185e40c90b'::uuid then
   if tg_op='DELETE' then return old; end if; return new;
 end if;
 select exists(select 1 from public.orders o where o.id=old.order_id and o.tenant_id=old.tenant_id
   and o.branch_id=old.branch_id and o.tenant_id='81c69db0-930a-4312-9319-80fcf61b4449'::uuid
   and o.branch_id='98845064-c288-42ad-bf7c-80185e40c90b'::uuid and o.metadata ? 'pos118_order_v1') into protected;
 if protected then raise exception 'POS118_ATOMIC_REVISION_REQUIRED'; end if;
 if tg_op='DELETE' then return old; end if;
 return new;
end;
$fn$;
revoke all on function app.pos118_guard_order_items_v1() from public,anon,authenticated,service_role;
grant execute on function app.pos118_guard_order_items_v1() to service_role;
create trigger trg_pos118_guard_order_items_v1 before insert or update or delete on public.order_items
for each row execute function app.pos118_guard_order_items_v1();

create function app.pos118_guard_order_snapshot_v1() returns trigger
language plpgsql security invoker set search_path=pg_catalog,public as $fn$
begin
 if old.tenant_id='81c69db0-930a-4312-9319-80fcf61b4449'::uuid
   and old.branch_id='98845064-c288-42ad-bf7c-80185e40c90b'::uuid and old.metadata ? 'pos118_order_v1' then
   if tg_op='DELETE' then raise exception 'POS118_ATOMIC_REVISION_REQUIRED'; end if;
   if row(new.id,new.tenant_id,new.branch_id,new.shift_id,new.order_type,new.table_id,new.pos_session_id,new.request_id,
     new.subtotal,new.discount_amount,new.gp_amount,new.tax_total,new.total_amount,new.grand_total,new.device_code,new.channel,new.cashier_user_id,new.created_by,new.metadata->'pos118_order_v1',new.metadata->'pos118_table_session_v1')
    is distinct from row(old.id,old.tenant_id,old.branch_id,old.shift_id,old.order_type,old.table_id,old.pos_session_id,old.request_id,
     old.subtotal,old.discount_amount,old.gp_amount,old.tax_total,old.total_amount,old.grand_total,old.device_code,old.channel,old.cashier_user_id,old.created_by,old.metadata->'pos118_order_v1',old.metadata->'pos118_table_session_v1') then
      raise exception 'POS118_ATOMIC_REVISION_REQUIRED'; end if;
 end if;
 if tg_op='DELETE' then return old; end if;
 return new;
end;
$fn$;
revoke all on function app.pos118_guard_order_snapshot_v1() from public,anon,authenticated,service_role;
grant execute on function app.pos118_guard_order_snapshot_v1() to service_role;
create trigger trg_pos118_guard_order_snapshot_v1 before update or delete on public.orders
for each row execute function app.pos118_guard_order_snapshot_v1();

-- Order lifecycle authorization is independent of the mutable catalog. Existing
-- immutable bills remain payable/voidable after menu deactivation/reclassification.
-- Future API must additionally enforce the canonical sales/void permission.
create function app.pos118_order_session_scope_v1(p_session_id uuid,p_manage boolean)
returns table(tenant_id uuid,branch_id uuid,user_id uuid,shift_id uuid)
language sql stable security invoker set search_path = pg_catalog,public
as $fn$
    select s.tenant_id,s.branch_id,s.user_id,s.shift_id
    from public.pos_sessions s
    join public.users_profiles u on u.id=s.user_id and u.is_active is true and u.archived_at is null
    join public.tenants t on t.id=s.tenant_id and t.is_active is true
    join public.branches b on b.id=s.branch_id and b.tenant_id=s.tenant_id and b.is_active is true
    join public.branch_devices d on d.id=s.device_id and d.tenant_id=s.tenant_id
      and d.branch_id=s.branch_id and d.device_code=s.device_code
      and d.status='active' and d.is_active is true and d.is_locked is false
    join public.tenant_data_lifecycle l on l.tenant_id=s.tenant_id
      and l.data_home='primary' and l.migration_status='idle' and l.access_locked is false
    join public.tenant_subscription_runtime r on r.tenant_id=s.tenant_id
      and r.access_locked is false and (r.expires_at is null or r.expires_at>statement_timestamp())
    join lateral (
      select c.package_id from public.tenant_subscription_contracts c
      where c.tenant_id=s.tenant_id order by c.created_at desc, c.id desc limit 1
    ) c on true
    join public.subscription_packages p on p.id=c.package_id and lower(p.code)='custom' and p.is_active is true
    join public.shifts sh on sh.id=s.shift_id and sh.tenant_id=s.tenant_id
      and sh.branch_id=s.branch_id and sh.status='open' and sh.device_code=s.device_code
    where s.id=p_session_id and s.status='active' and s.revoked_at is null
      and s.expires_at>statement_timestamp()
      and s.tenant_id='81c69db0-930a-4312-9319-80fcf61b4449'::uuid
      and s.branch_id='98845064-c288-42ad-bf7c-80185e40c90b'::uuid
      and s.device_id='03af6b52-18e3-4a55-a480-8d10ba51d354'::uuid and s.device_code='POS-118'
      and s.role in ('owner','manager','staff')
      and exists (select 1 from public.user_branch_roles m
        where m.user_id=s.user_id and m.tenant_id=s.tenant_id and m.branch_id=s.branch_id and m.role::text=s.role)
      and (p_manage is false or (p_manage is true and s.role in ('owner','manager')));
$fn$;
revoke all on function app.pos118_order_session_scope_v1(uuid,boolean) from public,anon,authenticated,service_role;
grant execute on function app.pos118_order_session_scope_v1(uuid,boolean) to service_role;

-- Dedicated bounded catalog for the exact authenticated POS118 cashier.
-- No partial list/fallback if the store starts using unsupported products.
create function public.pos118_takeaway_catalog_v1(p_session uuid)
returns jsonb language plpgsql stable security invoker set search_path=pg_catalog,public,app
as $fn$
declare e record; items jsonb; n integer; invalid boolean;
begin
 if current_user<>'service_role' then raise exception 'POS118_CATALOG_SCOPE_DENIED' using errcode='42501'; end if;
 select * into e from app.pos118_order_session_scope_v1(p_session,false);
 if not found then raise exception 'POS118_CATALOG_SCOPE_DENIED' using errcode='42501'; end if;
 with selected as (
 select p.id,p.name,p.price,p.metadata,p.is_combo,p.stock_deduction_mode
 from public.products p where p.tenant_id=e.tenant_id and p.branch_id=e.branch_id and p.is_active is true and p.deleted_at is null
 order by p.id limit 101
 )
 select count(*),coalesce(bool_or(
   p.is_combo is distinct from false or p.stock_deduction_mode is distinct from 'recipe_deduction'
   or p.name is null or length(btrim(p.name)) not between 1 and 500
   or p.price is null or p.price not between 0 and 9999999999.99
   or (p.metadata ? 'special_price' and p.metadata->'special_price'<>'null'::jsonb
     and not case when jsonb_typeof(p.metadata->'special_price')='number' then (p.metadata->>'special_price')::numeric between 0 and 9999999999.99 else false end)
   or not exists(select 1 from public.recipes r where r.tenant_id=e.tenant_id and r.branch_id=e.branch_id and r.product_id=p.id)
   or exists(select 1 from public.product_modifier_groups g where g.tenant_id=e.tenant_id and g.branch_id=e.branch_id and g.product_id=p.id and g.is_active is true)
 ),false),
 coalesce(jsonb_agg(jsonb_build_object('id',p.id,'name',p.name,'regular_satang',(round(p.price,2)*100)::bigint,
 'special_satang',case when jsonb_typeof(p.metadata->'special_price')='number' then (round((p.metadata->>'special_price')::numeric,2)*100)::bigint else null end) order by p.name,p.id),'[]'::jsonb)
 into n,invalid,items from selected p;
 if n not between 1 and 100 or invalid then raise exception 'POS118_CATALOG_UNSUPPORTED'; end if;
 return items;
end;
$fn$;
revoke all on function public.pos118_takeaway_catalog_v1(uuid) from public,anon,authenticated,service_role;
grant execute on function public.pos118_takeaway_catalog_v1(uuid) to service_role;

-- Lock ordering for every dedicated transaction: scoped session -> device ->
-- shift -> branch -> table/order -> catalog/ingredient. The branch lock also
-- prevents FK-backed stock movement inserts from inverting the ingredient lock.
create function app.pos118_lock_order_scope_v1(p_session uuid,p_manage boolean)
returns table(tenant_id uuid,branch_id uuid,user_id uuid,shift_id uuid)
language plpgsql volatile security invoker set search_path=pg_catalog,public,app as $fn$
declare e record;
begin
 if current_user<>'service_role' then return; end if;
 select * into e from app.pos118_order_session_scope_v1(p_session,p_manage);
 if not found then return; end if;
 perform 1 from public.pos_sessions s where s.id=p_session
   and s.tenant_id=e.tenant_id and s.branch_id=e.branch_id for update;
 if not found then return; end if;
 perform 1 from public.branch_devices d where d.id='03af6b52-18e3-4a55-a480-8d10ba51d354'::uuid
   and d.tenant_id=e.tenant_id and d.branch_id=e.branch_id and d.device_code='POS-118'
   and d.status='active' and d.is_active is true and d.is_locked is false for share;
 if not found then return; end if;
 perform 1 from public.shifts sh where sh.id=e.shift_id and sh.tenant_id=e.tenant_id and sh.branch_id=e.branch_id
   and sh.status='open' and sh.device_code='POS-118' for share;
 if not found then return; end if;
 perform 1 from public.branches b where b.id=e.branch_id and b.tenant_id=e.tenant_id and b.is_active is true for update;
 if not found then return; end if;
 return query select x.tenant_id,x.branch_id,x.user_id,x.shift_id
   from app.pos118_order_session_scope_v1(p_session,p_manage) x
   where x.tenant_id=e.tenant_id and x.branch_id=e.branch_id
     and x.user_id=e.user_id and x.shift_id=e.shift_id;
end;
$fn$;
revoke all on function app.pos118_lock_order_scope_v1(uuid,boolean) from public,anon,authenticated,service_role;
grant execute on function app.pos118_lock_order_scope_v1(uuid,boolean) to service_role;

-- Revision zero is a distinct compatibility contract, not "none": use the
-- whole existing recipe, never infer designated choices or change the manager's
-- configuration. Re-read this policy only after locking the product parent.
-- Same per-row rounding/order-type predicate as canonical recipe_requirements.
create function app.pos118_unconfigured_line_plan_v1(p_session uuid,p_product uuid,p_type text,p_kind text,
 p_quantity integer,p_choices jsonb,p_expected bigint)
returns jsonb language plpgsql stable security invoker set search_path=pg_catalog,public,app as $fn$
declare e record; pd record; v_base numeric; v_unit bigint; v_stock jsonb;
begin
 if current_user<>'service_role' or p_type is null or p_type not in ('dine_in','takeaway')
   or p_kind is null or p_kind not in ('regular','special') or p_quantity is null or p_quantity not between 1 and 999
   or p_expected is null or p_expected not between 0 and 999999999999
   or p_choices is distinct from '[]'::jsonb then raise exception 'POS118_UNCONFIGURED_LINE_INVALID'; end if;
 select * into e from app.pos118_menu_scope_v1(p_session,p_product,false);
 if not found or not exists(select 1 from app.pos118_order_session_scope_v1(p_session,false))
   then raise exception 'POS118_LINE_SCOPE_DENIED' using errcode='42501'; end if;
 if exists(select 1 from public.pos118_menu_choice_policies q
   where q.tenant_id=e.tenant_id and q.branch_id=e.branch_id and q.product_id=p_product)
   then raise exception 'POS118_MENU_POLICY_STALE'; end if;
 select p.price,p.metadata into pd from public.products p where p.id=p_product and p.tenant_id=e.tenant_id and p.branch_id=e.branch_id;
 if p_kind='special' then
   if jsonb_typeof(pd.metadata->'special_price') is distinct from 'number' then raise exception 'POS118_SPECIAL_PRICE_MISSING'; end if;
   v_base:=(pd.metadata->>'special_price')::numeric;
 else v_base:=pd.price; end if;
 if v_base is null or v_base not between 0 and 9999999999.99 then raise exception 'POS118_BASE_PRICE_INVALID'; end if;
 v_unit:=(round(v_base,2)*100)::bigint;
 if v_unit<>p_expected then raise exception 'POS118_PRICE_CHANGED'; end if;
 if v_unit*p_quantity>999999999999 then raise exception 'POS118_LINE_TOTAL_RANGE'; end if;
 -- A missing/archived ingredient or a recipe product without any recipe is not
 -- silently treated as a stock-free item. Pseudo unit stock recipe rows remain
 -- fixed requirements just as in the existing canonical transaction.
 if not exists(select 1 from public.recipes r where r.tenant_id=e.tenant_id and r.branch_id=e.branch_id
    and r.product_id=p_product)
   or exists(select 1 from public.recipes r left join public.ingredients i on i.id=r.ingredient_id
       and i.tenant_id=r.tenant_id and i.branch_id=r.branch_id
     where r.tenant_id=e.tenant_id and r.branch_id=e.branch_id and r.product_id=p_product
       and (not coalesce(r.applies_when_takeaway_only,false) or p_type='takeaway')
       and (i.id is null or i.name is null or starts_with(lower(btrim(i.name)),'__archived__:')
         or r.quantity_per_item is null or not (r.quantity_per_item>0 and r.quantity_per_item<=1000000000)))
 then raise exception 'POS118_RECIPE_INVALID'; end if;
 select coalesce(jsonb_agg(jsonb_build_object('ingredient_id',a.ingredient_id,'required_quantity',a.qty)
   order by a.ingredient_id),'[]'::jsonb) into v_stock from (
   select r.ingredient_id,sum(round(p_quantity*r.quantity_per_item,0)) qty
   from public.recipes r where r.tenant_id=e.tenant_id and r.branch_id=e.branch_id and r.product_id=p_product
     and (not coalesce(r.applies_when_takeaway_only,false) or p_type='takeaway')
   group by r.ingredient_id having sum(round(p_quantity*r.quantity_per_item,0))>0
 ) a;
 return jsonb_build_object('product_id',p_product,'order_type',p_type,'policy_revision',0,
  'quantity',p_quantity,'price_kind',p_kind,'base_satang',v_unit,'extra_satang',0,
  'unit_satang',v_unit,'line_total_satang',v_unit*p_quantity,'choices','[]'::jsonb,'stock_requirements',v_stock);
end;
$fn$;
revoke all on function app.pos118_unconfigured_line_plan_v1(uuid,uuid,text,text,integer,jsonb,bigint) from public,anon,authenticated,service_role;
grant execute on function app.pos118_unconfigured_line_plan_v1(uuid,uuid,text,text,integer,jsonb,bigint) to service_role;

-- Dedicated transaction, not exposed to browser. All inputs are choices or
-- expected amounts; authoritative price/stock from current locked recipe data.
create function public.pos118_create_order_v1(p_session uuid,p_request uuid,p_type text,p_table uuid,
 p_lines jsonb,p_discount_satang bigint,p_expected_total_satang bigint)
returns jsonb language plpgsql volatile security invoker set search_path=pg_catalog,public,app
set lock_timeout='5s' as $fn$
declare
 e record; existing record; line jsonb; plan jsonb; plans jsonb:='[]'; rec record;
 p_id uuid; v_order uuid:=gen_random_uuid(); v_item uuid; v_request text; v_table_session uuid;
 v_subtotal bigint:=0; v_total bigint; v_payload jsonb; v_note text;
 v_allow_negative boolean:=false; v_expected numeric; v_qty numeric; v_rev numeric;
begin
 if current_user<>'service_role' or p_session is null or p_request is null or p_type is null
   or p_type not in ('dine_in','takeaway') or (p_type='dine_in')<>(p_table is not null)
   or p_discount_satang is null or p_discount_satang<0 or p_expected_total_satang is null
   or p_expected_total_satang not between 0 and 999999999999 or jsonb_typeof(p_lines) is distinct from 'array'
   then raise exception 'POS118_ORDER_INPUT_INVALID'; end if;
 if jsonb_array_length(p_lines) not between 1 and 100 or pg_column_size(p_lines)>131072 then
   raise exception 'POS118_ORDER_INPUT_INVALID'; end if;
 for line in select value from jsonb_array_elements(p_lines) loop
   if jsonb_typeof(line) is distinct from 'object' or (select count(*) from jsonb_object_keys(line))<>5
     or jsonb_typeof(line->'product_id') is distinct from 'string'
     or (line->>'product_id') !~* '^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$'
     or coalesce(line->>'price_kind','') not in ('regular','special')
     or jsonb_typeof(line->'quantity') is distinct from 'number'
     or jsonb_typeof(line->'policy_revision') is distinct from 'number'
     or jsonb_typeof(line->'selection') is distinct from 'object' then raise exception 'POS118_ORDER_LINE_INVALID'; end if;
   if (select count(*) from jsonb_object_keys(line->'selection'))<>2 or
      jsonb_typeof(line->'selection'->'choices') is distinct from 'array' or
      jsonb_typeof(line->'selection'->'expected_unit_satang') is distinct from 'number' then raise exception 'POS118_ORDER_LINE_INVALID'; end if;
   v_qty:=(line->>'quantity')::numeric; v_rev:=(line->>'policy_revision')::numeric;
   v_expected:=(line->'selection'->>'expected_unit_satang')::numeric;
   if v_qty not between 1 and 999 or trunc(v_qty)<>v_qty or v_rev not between 0 and 9007199254740991
     or trunc(v_rev)<>v_rev or v_expected not between 0 and 999999999999 or trunc(v_expected)<>v_expected then raise exception 'POS118_ORDER_LINE_INVALID'; end if;
 end loop;
 -- Pin the exact current session and branch before any table or catalog locks.
 select * into e from app.pos118_lock_order_scope_v1(p_session,false);
 if not found then raise exception 'POS118_ORDER_SCOPE_DENIED' using errcode='42501'; end if;
 if p_expected_total_satang=0 then raise exception 'POS118_ZERO_TOTAL_UNSUPPORTED'; end if;
 v_request:='pos118-v1:'||p_request::text;
 v_payload:=jsonb_build_object('order_type',p_type,'table_id',p_table,'lines',p_lines,'discount_satang',p_discount_satang,'expected_total_satang',p_expected_total_satang);
 perform pg_advisory_xact_lock(hashtextextended(e.tenant_id::text||e.branch_id::text||v_request,0));
 select o.id,o.status,o.pos_session_id,o.metadata,o.total_amount into existing from public.orders o
 where o.tenant_id=e.tenant_id and o.branch_id=e.branch_id and o.request_id=v_request;
 if found then
   if existing.pos_session_id is distinct from p_session or existing.metadata->'pos118_order_v1' is distinct from v_payload then
     raise exception 'POS118_ORDER_RETRY_CONFLICT'; end if;
   return jsonb_build_object('order_id',existing.id,'status',existing.status,'total_satang',round(existing.total_amount*100)::bigint,'duplicate_request',true);
 end if;
 if p_table is not null then
   -- Only an unused, available table. Never attach to a legacy or QR bill.
   -- The existing partial unique index arbitrates concurrent session insertion;
   -- the existing canonical order triggers bind the new order to this session.
   perform 1 from public.dining_tables t where t.id=p_table and t.tenant_id=e.tenant_id and t.branch_id=e.branch_id
    and t.is_active is true and t.status='available' for update;
   if not found or exists(select 1 from public.table_bill_sessions q
      where q.tenant_id=e.tenant_id and q.branch_id=e.branch_id and q.table_id=p_table
      and q.status in ('open','ordering','pending_payment'))
      or exists(select 1 from public.table_qr_sessions q where q.tenant_id=e.tenant_id
        and q.branch_id=e.branch_id and q.table_id=p_table and q.status='active')
   then raise exception 'POS118_TABLE_UNAVAILABLE'; end if;
   v_table_session:=gen_random_uuid();
   insert into public.table_bill_sessions(id,tenant_id,branch_id,table_id,opened_by,status,metadata)
   values(v_table_session,e.tenant_id,e.branch_id,p_table,e.user_id,'open',
     jsonb_build_object('pos118_table_order_v1',v_order));

 end if;
 perform 1 from public.tenant_tax_settings t where t.tenant_id=e.tenant_id and t.branch_id=e.branch_id for share;
 perform 1 from public.branch_inventory_settings t where t.tenant_id=e.tenant_id and t.branch_id=e.branch_id for share;
 -- Reviewed initial scope mirrors existing default disabled tax setting.
 -- Enabled tax settings must go through the canonical tax/discount integration, not this candidate.
 if exists(select 1 from public.tenant_tax_settings t where t.tenant_id=e.tenant_id and t.branch_id=e.branch_id and t.is_enabled is true) then
   raise exception 'POS118_TAX_INTEGRATION_REQUIRED'; end if;
 perform 1 from public.products p where p.tenant_id=e.tenant_id and p.branch_id=e.branch_id
   and p.id in(select (x->>'product_id')::uuid from jsonb_array_elements(p_lines) x) order by p.id for update;
 perform 1 from public.recipes r where r.tenant_id=e.tenant_id and r.branch_id=e.branch_id
   and r.product_id in(select (x->>'product_id')::uuid from jsonb_array_elements(p_lines) x) order by r.id for share;
 perform 1 from public.ingredients i where i.tenant_id=e.tenant_id and i.branch_id=e.branch_id
   and i.id in(select r.ingredient_id from public.recipes r where r.tenant_id=e.tenant_id and r.branch_id=e.branch_id
     and r.product_id in(select (x->>'product_id')::uuid from jsonb_array_elements(p_lines) x)) order by i.id for update;
 perform 1 from public.pos118_menu_choice_policies q where q.tenant_id=e.tenant_id and q.branch_id=e.branch_id
   and q.product_id in(select (x->>'product_id')::uuid from jsonb_array_elements(p_lines) x) order by q.product_id for share;
 perform 1 from public.pos118_custom_ingredient_prices q where q.tenant_id=e.tenant_id and q.branch_id=e.branch_id
   and q.ingredient_id in(select r.ingredient_id from public.recipes r where r.tenant_id=e.tenant_id and r.branch_id=e.branch_id
     and r.product_id in(select (x->>'product_id')::uuid from jsonb_array_elements(p_lines) x)) order by q.ingredient_id for share;
 for line in select value from jsonb_array_elements(p_lines) loop
   p_id:=(line->>'product_id')::uuid;
   if (line->>'policy_revision')::bigint=0 then
     plan:=app.pos118_unconfigured_line_plan_v1(p_session,p_id,p_type,line->>'price_kind',(line->>'quantity')::integer,
       line->'selection'->'choices',(line->'selection'->>'expected_unit_satang')::bigint);
   else
     plan:=app.pos118_menu_line_plan_v1(p_session,p_id,p_type,line->>'price_kind',(line->>'quantity')::integer,
       line->'selection'->'choices',(line->'selection'->>'expected_unit_satang')::bigint,(line->>'policy_revision')::bigint);
   end if;
   v_subtotal:=v_subtotal+(plan->>'line_total_satang')::bigint;
   if v_subtotal>999999999999 then raise exception 'POS118_ORDER_TOTAL_RANGE'; end if;
   plans:=plans||jsonb_build_array(plan);
 end loop;
 v_total:=v_subtotal-p_discount_satang;
 if v_total=0 then raise exception 'POS118_ZERO_TOTAL_UNSUPPORTED'; end if;
 if v_total<0 or v_total<>p_expected_total_satang then raise exception 'POS118_ORDER_TOTAL_CHANGED'; end if;
 insert into public.orders(id,tenant_id,branch_id,shift_id,order_no,order_type,channel,table_id,subtotal,discount_amount,gp_amount,
   tax_total,total_amount,grand_total,status,created_by,request_id,device_code,cashier_user_id,pos_session_id,metadata)
 values(v_order,e.tenant_id,e.branch_id,e.shift_id,'POS118-'||v_order::text,p_type::public.order_type,'walk_home',p_table,
   v_subtotal/100.0,p_discount_satang/100.0,0,0,v_total/100.0,v_total/100.0,'queued',e.user_id,v_request,'POS-118',e.user_id,p_session,
   jsonb_build_object('pos118_order_v1',v_payload)
   ||case when v_table_session is null then '{}'::jsonb else jsonb_build_object('pos118_table_session_v1',v_table_session) end);
 -- Production has BEFORE lock + AFTER bind triggers. A missing/drifted
 -- canonical attachment must roll back the whole sale, not leave an orphan.
 if v_table_session is not null and (
    not exists(select 1 from public.table_bill_sessions q where q.id=v_table_session
      and q.tenant_id=e.tenant_id and q.branch_id=e.branch_id and q.table_id=p_table
      and q.order_id=v_order and q.status='ordering' and q.metadata->>'pos118_table_order_v1'=v_order::text)
    or not exists(select 1 from public.dining_tables t where t.id=p_table
      and t.tenant_id=e.tenant_id and t.branch_id=e.branch_id and t.status='ordering'))
 then raise exception 'POS118_TABLE_BIND_REQUIRED'; end if;
 for plan in select value from jsonb_array_elements(plans) loop
   v_item:=gen_random_uuid(); p_id:=(plan->>'product_id')::uuid;
   select string_agg((x->>'name')||case when (x->>'quantity')::integer>1 then ' x'||(x->>'quantity') else '' end,', ' order by ord)
     into v_note from jsonb_array_elements(plan->'choices') with ordinality as s(x,ord);
   insert into app.pos118_order_line_permits_v1 values(txid_current(),v_order,v_item,p_id,(plan->>'quantity')::numeric,
     (plan->>'unit_satang')::numeric/100,plan);
   insert into public.order_items(id,tenant_id,branch_id,order_id,product_id,quantity,unit_price,line_total,notes,name,metadata)
   select v_item,e.tenant_id,e.branch_id,v_order,p.id,(plan->>'quantity')::numeric,(plan->>'unit_satang')::numeric/100,
     (plan->>'line_total_satang')::numeric/100,v_note,p.name,jsonb_build_object('pos118_line_v1',plan)
   from public.products p where p.id=p_id and p.tenant_id=e.tenant_id and p.branch_id=e.branch_id;
   if not found or exists(select 1 from app.pos118_order_line_permits_v1 q where q.tx_id=txid_current() and q.item_id=v_item)
     then raise exception 'POS118_LINE_PERMIT_NOT_CONSUMED'; end if;
 end loop;
 select coalesce((select s.allow_negative_stock from public.branch_inventory_settings s where s.tenant_id=e.tenant_id and s.branch_id=e.branch_id),false) into v_allow_negative;
 for rec in select (r->>'ingredient_id')::uuid id,sum((r->>'required_quantity')::numeric) qty
   from jsonb_array_elements(plans) p cross join lateral jsonb_array_elements(p->'stock_requirements') r group by 1 order by 1 loop
   update public.ingredients i set quantity_on_hand=round(i.quantity_on_hand-rec.qty,0)
   where i.id=rec.id and i.tenant_id=e.tenant_id and i.branch_id=e.branch_id
     and (v_allow_negative or i.quantity_on_hand>=rec.qty);
   if not found then raise exception 'POS118_INSUFFICIENT_STOCK'; end if;
   insert into public.stock_movements(tenant_id,branch_id,ingredient_id,movement_type,quantity_delta,reason,ref_table,ref_id,created_by,request_id)
   values(e.tenant_id,e.branch_id,rec.id,'sale_deduction',-rec.qty,'POS118 immutable selection deduction','orders',v_order,e.user_id,
     'pos118-deduct:'||v_order::text||':'||rec.id::text);
 end loop;
 return jsonb_build_object('order_id',v_order,'status','queued','total_satang',v_total,'duplicate_request',false);
end;
$fn$;
revoke all on function public.pos118_create_order_v1(uuid,uuid,text,uuid,jsonb,bigint,bigint) from public,anon,authenticated,service_role;
grant execute on function public.pos118_create_order_v1(uuid,uuid,text,uuid,jsonb,bigint,bigint) to service_role;
-- Internal reconciliation of actual committed row values. This is a receipt
-- data contract only, never a printer job, HTML renderer, or reprint authority.
-- Called inside the locked payment transaction so any mismatch rolls back.
create function app.pos118_paid_receipt_v1(p_order uuid)
returns jsonb language plpgsql stable security invoker set search_path=pg_catalog,public as $fn$
declare o record; lines jsonb; line_count bigint; paid numeric; payment_count bigint;
 line_sum numeric; valid_lines boolean; valid_payment boolean;
begin
 if current_user<>'service_role' then raise exception 'POS118_RECEIPT_SCOPE_DENIED'; end if;
 select * into o from public.orders x where x.id=p_order
   and x.tenant_id='81c69db0-930a-4312-9319-80fcf61b4449'::uuid
   and x.branch_id='98845064-c288-42ad-bf7c-80185e40c90b'::uuid and x.device_code='POS-118'
   and x.metadata ? 'pos118_order_v1' and x.status='completed';
 if not found then raise exception 'POS118_RECEIPT_SCOPE_DENIED'; end if;
 select count(*),sum(i.line_total),coalesce(bool_and(coalesce(
   i.product_id::text=i.metadata->'pos118_line_v1'->>'product_id'
   and i.quantity=(i.metadata->'pos118_line_v1'->>'quantity')::numeric
   and i.unit_price*100=(i.metadata->'pos118_line_v1'->>'unit_satang')::numeric
   and i.line_total*100=(i.metadata->'pos118_line_v1'->>'line_total_satang')::numeric
   and i.line_total=i.quantity*i.unit_price and i.name is not null and i.quantity>0
   and i.metadata ? 'pos118_line_v1',false)),false),
   jsonb_agg(jsonb_build_object('item_id',i.id,'name',i.name,'quantity',i.quantity,
     'unit_satang',i.unit_price*100,'line_total_satang',i.line_total*100,
     'notes',i.notes,'choices',i.metadata->'pos118_line_v1'->'choices') order by i.id)
 into line_count,line_sum,valid_lines,lines
 from public.order_items i where i.order_id=o.id and i.tenant_id=o.tenant_id and i.branch_id=o.branch_id;
 select count(*),sum(p.amount),coalesce(bool_and(coalesce(p.method::text='cash' and p.amount>0
   and p.request_group_id like 'pos118-cash:%',false)),false)
 into payment_count,paid,valid_payment from public.payments p
 where p.order_id=o.id and p.tenant_id=o.tenant_id and p.branch_id=o.branch_id;
 if line_count=0 or line_count is distinct from jsonb_array_length(o.metadata->'pos118_order_v1'->'lines')::bigint
   or not valid_lines or line_sum is distinct from o.subtotal or payment_count<>1 or not valid_payment
   or paid is distinct from o.paid_total or paid is distinct from o.grand_total
   or o.total_amount is distinct from o.grand_total or o.grand_total<=0
   or o.grand_total is distinct from o.subtotal-o.discount_amount-o.gp_amount+o.tax_total
   or o.payment_completed_at is null or o.cash_received is null or o.cash_received<paid
   or o.change_amount is distinct from o.cash_received-paid
   then raise exception 'POS118_RECEIPT_RECONCILIATION_FAILED'; end if;
 return jsonb_build_object('order_id',o.id,'order_no',o.order_no,'order_type',o.order_type,
   'paid_at_iso',o.payment_completed_at,'lines',lines,'subtotal_satang',o.subtotal*100,'discount_satang',o.discount_amount*100,
   'tax_satang',o.tax_total*100,'total_satang',o.grand_total*100,'paid_satang',paid*100,
   'method','cash','cash_received_satang',o.cash_received*100,'change_satang',o.change_amount*100);
end;
$fn$;
revoke all on function app.pos118_paid_receipt_v1(uuid) from public,anon,authenticated,service_role;
grant execute on function app.pos118_paid_receipt_v1(uuid) to service_role;

-- Prevent a legacy table move/payment-lock/clear (including a second POS)
-- from mutating the candidate-owned association. Ordinary sessions continue
-- unchanged. SECURITY DEFINER is trigger-only, to inspect the private permit
-- even when the original caller is an authenticated legacy route.
create function app.pos118_guard_table_session_v1() returns trigger
language plpgsql security definer set search_path=pg_catalog,public,app as $fn$
declare permit record; order_key uuid;
begin
 if old.tenant_id='81c69db0-930a-4312-9319-80fcf61b4449'
   and old.branch_id='98845064-c288-42ad-bf7c-80185e40c90b' and old.metadata ? 'pos118_table_order_v1' then
   if tg_op='DELETE' then raise exception 'POS118_TABLE_SESSION_IMMUTABLE'; end if;
   if row(new.id,new.tenant_id,new.branch_id,new.table_id,new.opened_by,new.opened_at,new.metadata->'pos118_table_order_v1')
      is distinct from row(old.id,old.tenant_id,old.branch_id,old.table_id,old.opened_by,old.opened_at,old.metadata->'pos118_table_order_v1')
   then raise exception 'POS118_TABLE_SESSION_IMMUTABLE'; end if;
   if row(new.order_id,new.status,new.closed_at,new.closed_by)
      is not distinct from row(old.order_id,old.status,old.closed_at,old.closed_by) then return new; end if;
   order_key:=(old.metadata->>'pos118_table_order_v1')::uuid;
   -- Existing canonical AFTER INSERT binding, exactly once.
   if old.order_id is null and old.status='open' and new.order_id=order_key and new.status='ordering'
    and new.closed_at is null and new.closed_by is null
    and exists(select 1 from public.orders o where o.id=order_key and o.tenant_id=old.tenant_id
      and o.branch_id=old.branch_id and o.table_id=old.table_id and o.device_code='POS-118'
      and o.metadata->>'pos118_table_session_v1'=old.id::text and o.status='queued')
   then return new; end if;
   select * into permit from app.pos118_lifecycle_permits_v1 x where x.tx_id=txid_current() and x.order_id=order_key;
   if not found or old.order_id is distinct from order_key or new.order_id is distinct from order_key
     or old.status<>'ordering' or new.closed_at is null or old.closed_at is not null or new.closed_by is distinct from permit.actor_id
     or not ((permit.action in ('cash','transfer') and new.status='closed') or (permit.action='void' and new.status='cancelled'))
   then raise exception 'POS118_TABLE_SESSION_IMMUTABLE'; end if;
 elsif tg_op='UPDATE' and new.tenant_id='81c69db0-930a-4312-9319-80fcf61b4449'
   and new.branch_id='98845064-c288-42ad-bf7c-80185e40c90b' and new.metadata ? 'pos118_table_order_v1' then
   raise exception 'POS118_TABLE_SESSION_IMMUTABLE';
 end if;
 if tg_op='DELETE' then return old; end if; return new;
end;
$fn$;
revoke all on function app.pos118_guard_table_session_v1() from public,anon,authenticated,service_role;
create trigger trg_pos118_guard_table_session_v1 before update or delete on public.table_bill_sessions
for each row execute function app.pos118_guard_table_session_v1();

-- No customer QR mutations until QR delta/stock integration is reviewed.
-- Exact candidate session only; the existing QR behavior elsewhere survives.
create function app.pos118_guard_candidate_table_qr_v1() returns trigger
language plpgsql security definer set search_path=pg_catalog,public as $fn$
begin
 if new.status='active' and new.tenant_id='81c69db0-930a-4312-9319-80fcf61b4449'
   and new.branch_id='98845064-c288-42ad-bf7c-80185e40c90b'
   and exists(select 1 from public.table_bill_sessions q where q.id=new.table_session_id
     and q.tenant_id=new.tenant_id and q.branch_id=new.branch_id and q.metadata ? 'pos118_table_order_v1')
 then raise exception 'POS118_TABLE_QR_INTEGRATION_REQUIRED'; end if;
 return new;
end;
$fn$;
revoke all on function app.pos118_guard_candidate_table_qr_v1() from public,anon,authenticated,service_role;
create trigger trg_pos118_guard_candidate_table_qr_v1 before insert or update of status,table_session_id,tenant_id,branch_id on public.table_qr_sessions
for each row execute function app.pos118_guard_candidate_table_qr_v1();

-- Match canonical set_table_payment_lock_tx lock order: session -> table ->
-- order. A contended legacy session/table fails immediately, before payment or
-- stock mutation; a retry is safe. Historical sessions never lock a new bill.
create function app.pos118_prelock_table_v1(p_order uuid,p_shift uuid,p_session uuid)
returns void language plpgsql security invoker set search_path=pg_catalog,public,app as $fn$
declare o record; q record;
begin
 if current_user<>'service_role' then raise exception 'POS118_TABLE_SCOPE_DENIED'; end if;
 select x.* into o from public.orders x where x.id=p_order
   and x.tenant_id='81c69db0-930a-4312-9319-80fcf61b4449'
   and x.branch_id='98845064-c288-42ad-bf7c-80185e40c90b' and x.device_code='POS-118'
   and x.shift_id=p_shift and (p_session is null or x.pos_session_id=p_session)
   and x.metadata ? 'pos118_order_v1';
 if not found then return; end if;
 if o.order_type='takeaway' and o.table_id is null then return; end if;
 if o.order_type<>'dine_in' or o.table_id is null or not (o.metadata ? 'pos118_table_session_v1')
 then raise exception 'POS118_TABLE_SCOPE_DENIED'; end if;
 select * into q from public.table_bill_sessions x
   where x.id=(o.metadata->>'pos118_table_session_v1')::uuid and x.tenant_id=o.tenant_id
   and x.branch_id=o.branch_id and x.table_id=o.table_id and x.order_id=o.id
   and x.metadata->>'pos118_table_order_v1'=o.id::text for update nowait;
 if not found then raise exception 'POS118_TABLE_BIND_REQUIRED'; end if;
 if q.status='ordering' and q.closed_at is null then
   perform 1 from public.dining_tables t where t.id=o.table_id and t.tenant_id=o.tenant_id
     and t.branch_id=o.branch_id and t.is_active is true and t.status='ordering' for update nowait;
   if not found then raise exception 'POS118_TABLE_STATE_CHANGED'; end if;
 elsif not (q.status in ('closed','cancelled') and q.closed_at is not null) then
   raise exception 'POS118_TABLE_STATE_CHANGED';
 end if;
end;
$fn$;
revoke all on function app.pos118_prelock_table_v1(uuid,uuid,uuid) from public,anon,authenticated,service_role;
grant execute on function app.pos118_prelock_table_v1(uuid,uuid,uuid) to service_role;

-- Close only the exact canonical session belonging to this immutable order.
-- All writes occur inside the same financial/stock transaction. QR/kitchen
-- integration is not released by this candidate; refuse an active QR session.
create function app.pos118_finish_table_v1(p_order uuid,p_replayed boolean)
returns void language plpgsql security invoker set search_path=pg_catalog,public,app as $fn$
declare o record; q record; permit record; terminal text;
begin
 if current_user<>'service_role' or p_replayed is null then raise exception 'POS118_TABLE_SCOPE_DENIED'; end if;
 select * into o from public.orders x where x.id=p_order and x.tenant_id='81c69db0-930a-4312-9319-80fcf61b4449'
  and x.branch_id='98845064-c288-42ad-bf7c-80185e40c90b' and x.device_code='POS-118'
  and x.metadata ? 'pos118_order_v1' for update;
 if not found then raise exception 'POS118_TABLE_SCOPE_DENIED'; end if;
 if o.order_type='takeaway' and o.table_id is null then return; end if;
 if o.order_type<>'dine_in' or o.table_id is null or not (o.metadata ? 'pos118_table_session_v1')
 then raise exception 'POS118_TABLE_SCOPE_DENIED'; end if;
 select * into permit from app.pos118_lifecycle_permits_v1 x where x.tx_id=txid_current() and x.order_id=o.id;
 if not found then raise exception 'POS118_TABLE_SCOPE_DENIED'; end if;
 if permit.action in ('cash','transfer') and o.status='completed' and o.paid_total=o.grand_total then terminal:='closed';
 elsif permit.action='void' and o.status='cancelled' and coalesce(o.paid_total,0)=0 then terminal:='cancelled';
 else raise exception 'POS118_TABLE_TERMINAL_MISMATCH'; end if;
 -- On replay, inspect only the historical session; a later customer may
 -- already occupy the same table. Never release the later customer's table.
 select * into q from public.table_bill_sessions x where x.id=(o.metadata->>'pos118_table_session_v1')::uuid
   and x.tenant_id=o.tenant_id and x.branch_id=o.branch_id and x.table_id=o.table_id
   and x.order_id=o.id and x.metadata->>'pos118_table_order_v1'=o.id::text for update nowait;
 if not found then raise exception 'POS118_TABLE_BIND_REQUIRED'; end if;
 if p_replayed then
   if q.status is distinct from terminal or q.closed_at is null then raise exception 'POS118_TABLE_TERMINAL_MISMATCH'; end if;
   return;
 end if;
 perform 1 from public.dining_tables t where t.id=o.table_id and t.tenant_id=o.tenant_id
   and t.branch_id=o.branch_id and t.is_active is true and t.status='ordering' for update nowait;
 if not found then raise exception 'POS118_TABLE_STATE_CHANGED'; end if;
 if q.status<>'ordering' or q.closed_at is not null
   or exists(select 1 from public.table_qr_sessions r where r.tenant_id=o.tenant_id and r.branch_id=o.branch_id
      and r.table_session_id=q.id and r.status='active')
 then raise exception 'POS118_TABLE_STATE_CHANGED'; end if;
 update public.table_bill_sessions x set status=terminal,closed_by=permit.actor_id,closed_at=now()
 where x.id=q.id and x.tenant_id=o.tenant_id and x.branch_id=o.branch_id and x.order_id=o.id and x.status='ordering';
 if not found then raise exception 'POS118_TABLE_STATE_CHANGED'; end if;
 if exists(select 1 from public.table_bill_sessions x where x.tenant_id=o.tenant_id and x.branch_id=o.branch_id
     and x.table_id=o.table_id and x.status in ('open','ordering','pending_payment'))
 then raise exception 'POS118_TABLE_STATE_CHANGED'; end if;
 update public.dining_tables t set status='available' where t.id=o.table_id and t.tenant_id=o.tenant_id
  and t.branch_id=o.branch_id and t.status='ordering';
 if not found then raise exception 'POS118_TABLE_STATE_CHANGED'; end if;
end;
$fn$;
revoke all on function app.pos118_finish_table_v1(uuid,boolean) from public,anon,authenticated,service_role;
grant execute on function app.pos118_finish_table_v1(uuid,boolean) to service_role;

-- Candidate adapter for one exact cash tender. Actual cash received is a
-- distinct amount; change is calculated on the server. No transfer/refund/
-- printing path or external money collection is added here.
create function public.pos118_cash_pay_v1(p_session uuid,p_order uuid,p_request uuid,p_paid_satang bigint,
 p_cash_received_satang bigint)
returns jsonb language plpgsql volatile security invoker set search_path=pg_catalog,public,app set lock_timeout='5s' as $fn$
declare o record; e record; v record; expected bigint; paid numeric; receipt jsonb;
begin
 if current_user<>'service_role' or p_request is null or p_paid_satang is null or p_paid_satang<=0
   or p_cash_received_satang is null or p_cash_received_satang not between p_paid_satang and 999999999999
   then raise exception 'POS118_PAYMENT_INVALID'; end if;
 select * into e from app.pos118_lock_order_scope_v1(p_session,false);
 if not found then raise exception 'POS118_PAYMENT_SCOPE_DENIED'; end if;
 perform app.pos118_prelock_table_v1(p_order,e.shift_id,p_session);
 select * into o from public.orders where id=p_order and tenant_id='81c69db0-930a-4312-9319-80fcf61b4449'::uuid
  and branch_id='98845064-c288-42ad-bf7c-80185e40c90b'::uuid and device_code='POS-118'
  and pos_session_id=p_session and metadata ? 'pos118_order_v1' for update;
 if not found then raise exception 'POS118_PAYMENT_SCOPE_DENIED'; end if;
 if e.shift_id<>o.shift_id then raise exception 'POS118_PAYMENT_SCOPE_DENIED'; end if;
 if o.metadata ? 'pos118_refund_v1' then raise exception 'POS118_ORDER_ALREADY_REFUNDED'; end if;
 expected:=round(o.grand_total*100)::bigint;
 if p_paid_satang<>expected or o.total_amount<>o.grand_total then raise exception 'POS118_PAYMENT_TOTAL_MISMATCH'; end if;
 select coalesce(sum(p.amount),0) into paid from public.payments p where p.order_id=o.id and p.tenant_id=o.tenant_id and p.branch_id=o.branch_id;
 if paid<>0 and paid*100<>expected then raise exception 'POS118_PAYMENT_TOTAL_MISMATCH'; end if;
 if exists(select 1 from public.payments p where p.order_id=o.id and p.tenant_id=o.tenant_id and p.branch_id=o.branch_id
   and (p.method::text is distinct from 'cash' or p.request_group_id is distinct from 'pos118-cash:'||p_request::text))
   or (paid<>0 and (o.cash_received*100 is distinct from p_cash_received_satang::numeric
     or o.change_amount*100 is distinct from (p_cash_received_satang-expected)::numeric))
   then raise exception 'POS118_PAYMENT_RETRY_CONFLICT'; end if;
 insert into app.pos118_lifecycle_permits_v1(tx_id,order_id,action,actor_id,request_group,amount)
 values(txid_current(),o.id,'cash',e.user_id,'pos118-cash:'||p_request::text,p_paid_satang/100.0);
 select * into v from app.complete_pos_payment_tx(o.tenant_id,o.branch_id,o.id,e.user_id,
   jsonb_build_array(jsonb_build_object('method','cash','amount',p_paid_satang/100.0)), 'pos118-cash:'||p_request::text);
 if v.total_paid*100<>expected or v.order_status<>'completed' then raise exception 'POS118_PAYMENT_TOTAL_MISMATCH'; end if;
 if not v.duplicate_request then
   update public.orders x set cash_received=p_cash_received_satang/100.0,
     change_amount=(p_cash_received_satang-expected)/100.0
   where x.id=o.id and x.tenant_id=o.tenant_id and x.branch_id=o.branch_id;
 end if;
 perform app.pos118_finish_table_v1(o.id,v.duplicate_request);
 delete from app.pos118_lifecycle_permits_v1 q where q.tx_id=txid_current() and q.order_id=o.id;
 receipt:=app.pos118_paid_receipt_v1(o.id);
 return jsonb_build_object('order_id',o.id,'total_satang',expected,'paid_satang',round(v.total_paid*100)::bigint,
   'status',v.order_status,'duplicate_request',v.duplicate_request,'receipt',receipt);
end;
$fn$;
revoke all on function public.pos118_cash_pay_v1(uuid,uuid,uuid,bigint,bigint) from public,anon,authenticated,service_role;
grant execute on function public.pos118_cash_pay_v1(uuid,uuid,uuid,bigint,bigint) to service_role;

-- Unpaid queued cancellation only; paid refunds and revised bills stay blocked.
create function public.pos118_unpaid_void_v1(p_session uuid,p_order uuid)
returns jsonb language plpgsql volatile security invoker set search_path=pg_catalog,public,app set lock_timeout='5s' as $fn$
declare o record; e record; v record;
begin
 if current_user<>'service_role' then raise exception 'POS118_VOID_SCOPE_DENIED'; end if;
 select * into e from app.pos118_lock_order_scope_v1(p_session,true);
 if not found then raise exception 'POS118_VOID_SCOPE_DENIED'; end if;
 perform app.pos118_prelock_table_v1(p_order,e.shift_id,null);
 select * into o from public.orders where id=p_order and tenant_id='81c69db0-930a-4312-9319-80fcf61b4449'::uuid
   and branch_id='98845064-c288-42ad-bf7c-80185e40c90b'::uuid and device_code='POS-118'
   and metadata ? 'pos118_order_v1' for update;
 if not found then raise exception 'POS118_VOID_SCOPE_DENIED'; end if;
 if e.shift_id<>o.shift_id then raise exception 'POS118_VOID_SCOPE_DENIED'; end if;
 if o.status not in ('queued','cancelled') or coalesce(o.paid_total,0)<>0 or exists(select 1 from public.payments p
   where p.order_id=o.id and p.tenant_id=o.tenant_id and p.branch_id=o.branch_id) then raise exception 'POS118_REFUND_INTEGRATION_REQUIRED'; end if;
 insert into app.pos118_lifecycle_permits_v1(tx_id,order_id,action,actor_id)
 values(txid_current(),o.id,'void',e.user_id);
 select * into v from app.void_order_and_restore_stock_tx(o.tenant_id,o.branch_id,o.id,e.user_id,'POS118 unpaid bill cancellation',false);
 perform app.pos118_finish_table_v1(o.id,v.already_cancelled);
 delete from app.pos118_lifecycle_permits_v1 q where q.tx_id=txid_current() and q.order_id=o.id;
 return jsonb_build_object('order_id',o.id,'already_cancelled',v.already_cancelled,'restored_ingredient_count',v.restored_ingredient_count,'restored_quantity',v.restored_quantity);
end;
$fn$;
revoke all on function public.pos118_unpaid_void_v1(uuid,uuid) from public,anon,authenticated,service_role;
grant execute on function public.pos118_unpaid_void_v1(uuid,uuid) to service_role;
-- Candidate revision of an unpaid takeaway bill. Keep the original
-- immutable order/ledger for audit, void and recreate atomically. Do not wire
-- a dine-in/table-session or kitchen-dispatched order to this adapter until
-- its canonical session, cancellation approval and kitchen delta are integrated.
create table app.pos118_takeaway_replacements_v1(
 tenant_id uuid not null check(tenant_id='81c69db0-930a-4312-9319-80fcf61b4449'::uuid),
 branch_id uuid not null check(branch_id='98845064-c288-42ad-bf7c-80185e40c90b'::uuid),
 original_order_id uuid primary key references public.orders(id),
 replacement_order_id uuid not null unique references public.orders(id),
 session_id uuid not null, request_id uuid not null unique,
 payload jsonb not null, actor_id uuid not null, created_at timestamptz not null default statement_timestamp(),
 check(original_order_id<>replacement_order_id)
);
alter table app.pos118_takeaway_replacements_v1 enable row level security;
revoke all on app.pos118_takeaway_replacements_v1 from public,anon,authenticated,service_role;
grant select,insert on app.pos118_takeaway_replacements_v1 to service_role;

create function public.pos118_replace_unpaid_takeaway_v1(p_session uuid,p_order uuid,p_request uuid,
 p_lines jsonb,p_discount_satang bigint,p_expected_total_satang bigint)
returns jsonb language plpgsql volatile security invoker set search_path=pg_catalog,public,app
set lock_timeout='5s' as $fn$
declare e record; o record; prev record; v_payload jsonb; created jsonb; replacement_id uuid; replacement record;
begin
 if current_user<>'service_role' or p_request is null or p_order is null or p_session is null
   or jsonb_typeof(p_lines) is distinct from 'array' or pg_column_size(p_lines)>131072
   then raise exception 'POS118_REVISION_INVALID'; end if;
 select * into e from app.pos118_lock_order_scope_v1(p_session,true);
 if not found then raise exception 'POS118_REVISION_SCOPE_DENIED'; end if;
 select x.* into o from public.orders x where x.id=p_order and x.tenant_id=e.tenant_id and x.branch_id=e.branch_id
   and x.device_code='POS-118' and x.shift_id=e.shift_id and x.pos_session_id=p_session
   and x.order_type='takeaway' and x.table_id is null and x.metadata ? 'pos118_order_v1' for update;
 if not found then raise exception 'POS118_REVISION_SCOPE_DENIED'; end if;
 v_payload:=jsonb_build_object('lines',p_lines,'discount_satang',p_discount_satang,'expected_total_satang',p_expected_total_satang);
 select * into prev from app.pos118_takeaway_replacements_v1 r
 where r.tenant_id=e.tenant_id and r.branch_id=e.branch_id and r.original_order_id=o.id;
 if found then
   if prev.request_id is distinct from p_request or prev.session_id is distinct from p_session
     or prev.payload is distinct from v_payload then raise exception 'POS118_REVISION_RETRY_CONFLICT'; end if;
   select x.id,x.status,x.grand_total into replacement from public.orders x
    where x.id=prev.replacement_order_id and x.tenant_id=e.tenant_id and x.branch_id=e.branch_id
    and x.device_code='POS-118' and x.pos_session_id=p_session and x.shift_id=e.shift_id
    and x.order_type='takeaway' and x.metadata ? 'pos118_order_v1' for update;
   if not found or replacement.grand_total*100 is distinct from p_expected_total_satang::numeric
      then raise exception 'POS118_REVISION_RETRY_CONFLICT'; end if;
   return jsonb_build_object('original_order_id',o.id,'order_id',replacement.id,'status',replacement.status,
     'total_satang',p_expected_total_satang,'duplicate_request',true);
 end if;
 if o.status<>'queued' or coalesce(o.paid_total,0)<>0 or exists(select 1 from public.payments p where p.order_id=o.id
    and p.tenant_id=e.tenant_id and p.branch_id=e.branch_id)
 then raise exception 'POS118_REVISION_UNPAID_REQUIRED'; end if;
 if exists(select 1 from public.orders x where x.tenant_id=e.tenant_id and x.branch_id=e.branch_id
    and x.request_id='pos118-v1:'||p_request::text)
   or exists(select 1 from app.pos118_takeaway_replacements_v1 r where r.request_id=p_request)
 then raise exception 'POS118_REVISION_RETRY_CONFLICT'; end if;
 -- Both canonical restore and new create are in this same caller transaction.
 -- Any stale quote, insufficient stock, or insert failure rolls back BOTH.
 perform public.pos118_unpaid_void_v1(p_session,o.id);
 created:=public.pos118_create_order_v1(p_session,p_request,'takeaway',null,p_lines,p_discount_satang,p_expected_total_satang);
 if (created->>'duplicate_request')::boolean is distinct from false then raise exception 'POS118_REVISION_RETRY_CONFLICT'; end if;
 replacement_id:=(created->>'order_id')::uuid;
 insert into app.pos118_takeaway_replacements_v1(tenant_id,branch_id,original_order_id,replacement_order_id,session_id,request_id,payload,actor_id)
 values(e.tenant_id,e.branch_id,o.id,replacement_id,p_session,p_request,v_payload,e.user_id);
 return jsonb_build_object('original_order_id',o.id,'order_id',replacement_id,'status',created->>'status',
   'total_satang',created->'total_satang','duplicate_request',false);
end;
$fn$;
revoke all on function public.pos118_replace_unpaid_takeaway_v1(uuid,uuid,uuid,jsonb,bigint,bigint) from public,anon,authenticated,service_role;
grant execute on function public.pos118_replace_unpaid_takeaway_v1(uuid,uuid,uuid,jsonb,bigint,bigint) to service_role;
-- Manager-only standalone cancellation: exact same-session takeaway bill,
-- no replacement or paid order, canonical stock restoration and safe replay.
create function public.pos118_cancel_unpaid_takeaway_v1(p_session uuid,p_order uuid,p_expected_total_satang bigint)
returns jsonb language plpgsql volatile security invoker set search_path=pg_catalog,public,app
set lock_timeout='5s' as $fn$
declare e record; o record; v jsonb;
begin
 if current_user<>'service_role' or p_expected_total_satang is null or p_expected_total_satang<=0
 then raise exception 'POS118_VOID_SCOPE_DENIED'; end if;
 select * into e from app.pos118_lock_order_scope_v1(p_session,true);
 if not found then raise exception 'POS118_VOID_SCOPE_DENIED' using errcode='42501'; end if;
 select x.* into o from public.orders x where x.id=p_order and x.tenant_id=e.tenant_id and x.branch_id=e.branch_id
   and x.device_code='POS-118' and x.shift_id=e.shift_id and x.pos_session_id=p_session
   and x.order_type='takeaway' and x.table_id is null and x.metadata ? 'pos118_order_v1' for update;
 if not found then raise exception 'POS118_VOID_SCOPE_DENIED' using errcode='42501'; end if;
 if o.grand_total*100 is distinct from p_expected_total_satang::numeric
   or exists(select 1 from app.pos118_takeaway_replacements_v1 r where r.original_order_id=o.id)
 then raise exception 'POS118_VOID_CONFLICT'; end if;
 v:=public.pos118_unpaid_void_v1(p_session,o.id);
 return v||jsonb_build_object('status','cancelled','total_satang',p_expected_total_satang);
end;
$fn$;
revoke all on function public.pos118_cancel_unpaid_takeaway_v1(uuid,uuid,bigint) from public,anon,authenticated,service_role;
grant execute on function public.pos118_cancel_unpaid_takeaway_v1(uuid,uuid,bigint) to service_role;
commit;
