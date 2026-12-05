-- Installable scoped cash writer, awaiting migration generation and review.
-- Keep the foundation hard empty fence and service EXECUTE revoked.
-- No live apply, grant widening on existing tables, or activation in this SQL.
set local lock_timeout='3s';
set local statement_timeout='30s';
do $guard$ declare r record;n int;
begin
 if not exists(select 1 from pg_constraint where conrelid=to_regclass('public.rw_checkout_release') and conname='rw_checkout_install_empty_fence' and convalidated and pg_get_expr(conbin,conrelid)='false') then raise exception 'RW_DORMANT_FOUNDATION_REQUIRED';end if;
 if to_regclass('app.rw_cash_price_permits_v1') is not null or to_regprocedure('public.rw_checkout_cash_v1(uuid,uuid,uuid,uuid,uuid,jsonb,bigint,bigint,text,uuid,text)') is not null then raise exception 'RW_RPC_NAME_COLLISION';end if;
 for r in select * from (values
 ('app','enforce_non_delivery_catalog_unit_price','8e212fc42d22d382c7739966d18efa6e'),
 ('app','create_pos_order_tx','5e128ef6be57907e4639bb2f094240be'),
 ('app','complete_pos_payment_tx','97d294cd48f4fd3c8038a9542f34619e'),
 ('app','sync_orders_financial_pair','9035afc35dca98824ab0d6a52c8471cf'),
 ('public','create_pos_order_tx','7c4b69b87abfeb7d96b9f7405556b573'),
 ('public','complete_pos_payment_tx','78c57b956c99e4c390d1b866b05ee645')) t(ns,fn,hash) loop
  select count(*) into n from pg_proc p join pg_namespace s on s.oid=p.pronamespace where s.nspname=r.ns and p.proname=r.fn and md5(pg_get_functiondef(p.oid))=r.hash;
  if n<>1 or (select count(*) from pg_proc p join pg_namespace s on s.oid=p.pronamespace where s.nspname=r.ns and p.proname=r.fn)<>1 then raise exception 'RW_CANONICAL_DRIFT:%.%',r.ns,r.fn;end if;
 end loop;
end $guard$;
create table app.rw_cash_price_permits_v1(
 tenant_id uuid not null,branch_id uuid not null,request_key text not null,transaction_id bigint not null,
 actor_id uuid not null,shift_id uuid not null,release_revision bigint not null,
 product_id uuid not null,product_revision timestamptz not null,base_quantity bigint not null check(base_quantity between 1 and 999999999),
 unit_minor bigint not null check(unit_minor between 1 and 999999999999),
 primary key(tenant_id,branch_id,request_key,product_id)
);
alter table app.rw_cash_price_permits_v1 enable row level security;
revoke all on app.rw_cash_price_permits_v1 from public,anon,authenticated,service_role;

CREATE OR REPLACE FUNCTION app.enforce_non_delivery_catalog_unit_price()
 RETURNS trigger
 LANGUAGE plpgsql
 SET search_path TO 'pg_catalog', 'public', 'app', 'extensions'
AS $function$
declare
  v_order_type public.order_type;
  v_catalog_price numeric;
  v_product_metadata jsonb;
  v_special_price numeric;
  v_native jsonb;
  v_selected jsonb;
  v_selected_count int;
  v_recognized_count int;
  v_delta numeric;
  v_expected numeric;
  v_kind text;
  v_group record;
  v_group_count int;
begin
  -- The reserved RW request namespace must have a current-transaction permit.
  -- No client metadata, GUC, or reusable quote grants a price override.
  if exists(select 1 from public.orders o where o.id=new.order_id and o.tenant_id=new.tenant_id and o.branch_id=new.branch_id and o.request_id like 'rw-live:%') then
    if tg_op<>'INSERT' or not exists(
     select 1 from app.rw_cash_price_permits_v1 p
     join public.orders o on o.tenant_id=p.tenant_id and o.branch_id=p.branch_id and o.request_id=p.request_key
     join public.rw_checkout_release rel on rel.tenant_id=p.tenant_id and rel.branch_id=p.branch_id
     join public.products c on c.id=p.product_id and c.tenant_id=p.tenant_id and c.branch_id=p.branch_id
     where p.transaction_id=txid_current() and o.id=new.order_id and o.tenant_id=new.tenant_id and o.branch_id=new.branch_id
     and o.created_by=p.actor_id and o.shift_id=p.shift_id and o.order_type='takeaway' and o.channel='pos' and o.status='queued'
     and rel.checkout_enabled and rel.payment_enabled and rel.revision=p.release_revision
     and p.product_id=new.product_id and p.base_quantity=new.quantity and p.unit_minor::numeric/100=new.unit_price
     and c.is_active and c.deleted_at is null and c.updated_at=p.product_revision)
    then raise exception 'RW_LIVE_PRICE_PERMIT_REQUIRED';end if;
    new.line_total:=round(new.quantity*new.unit_price,2);
    return new;
  end if;
  if new.quantity is null or new.quantity < 0 then
    raise exception 'INVALID_ITEM_QTY';
  end if;

  if new.quantity = 0 then
    if tg_op <> 'UPDATE' then
      raise exception 'INVALID_ITEM_QTY';
    end if;

    if old.quantity is null
      or old.quantity <= 0
      or coalesce(new.metadata->>'bill_line_state', '') <> 'cancelled'
      or new.tenant_id is distinct from old.tenant_id
      or new.branch_id is distinct from old.branch_id
      or new.order_id is distinct from old.order_id
      or new.product_id is distinct from old.product_id
      or new.unit_price is distinct from old.unit_price
    then
      raise exception 'INVALID_ITEM_QTY';
    end if;

    new.line_total := 0;
    return new;
  end if;

  select o.order_type
    into v_order_type
  from public.orders o
  where o.id = new.order_id
    and o.tenant_id = new.tenant_id
    and o.branch_id = new.branch_id;

  if not found then
    raise exception 'ORDER_NOT_FOUND_FOR_ITEM';
  end if;

  select p.price, p.metadata
    into v_catalog_price, v_product_metadata
  from public.products p
  where p.id = new.product_id
    and p.tenant_id = new.tenant_id
    and p.branch_id = new.branch_id
    and p.is_active = true;

  if not found then
    raise exception 'PRODUCT_NOT_FOUND:%', new.product_id;
  end if;

  if v_order_type <> 'delivery_manual'::public.order_type then
    v_special_price := case
      when jsonb_typeof(v_product_metadata->'special_price')='number'
        and (v_product_metadata->>'special_price')::numeric >= 0
      then round((v_product_metadata->>'special_price')::numeric, 2)
      else null
    end;
    v_native := coalesce(new.metadata,'{}'::jsonb)->'native_selection';
    if v_native is not null then
      if jsonb_typeof(v_native) <> 'object'
        or coalesce(v_native->>'price_kind','') not in ('regular','special')
        or jsonb_typeof(v_native->'modifier_option_ids') <> 'array'
        or jsonb_typeof(v_native->'cart_line_id') <> 'string'
        or length(coalesce(v_native->>'cart_line_id','')) not between 3 and 150
      then
        raise exception 'INVALID_NATIVE_SELECTION';
      end if;
      v_kind := v_native->>'price_kind';
      v_selected := v_native->'modifier_option_ids';
      v_selected_count := jsonb_array_length(v_selected);
      if v_selected_count > 24 or exists(
        select 1 from jsonb_array_elements_text(v_selected) selected(id)
        where selected.id !~* '^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$'
      ) then
        raise exception 'INVALID_NATIVE_MODIFIER_IDS';
      end if;
      select count(*), coalesce(sum(mo.price_delta),0)
        into v_recognized_count, v_delta
      from jsonb_array_elements_text(v_selected) selected(id)
      join public.product_modifier_options mo on mo.id=selected.id::uuid
        and mo.tenant_id=new.tenant_id and mo.branch_id=new.branch_id and mo.is_active
      join public.product_modifier_groups mg on mg.id=mo.group_id
        and mg.tenant_id=new.tenant_id and mg.branch_id=new.branch_id
        and mg.product_id=new.product_id and mg.is_active;
      if v_recognized_count <> v_selected_count
        or v_selected_count <> (
          select count(distinct picked.id) from jsonb_array_elements_text(v_selected) picked(id)
        )
      then
        raise exception 'INVALID_NATIVE_MODIFIER_IDS';
      end if;
      for v_group in
        select id, selection_type, is_required, min_select, max_select
        from public.product_modifier_groups
        where tenant_id=new.tenant_id and branch_id=new.branch_id
          and product_id=new.product_id and is_active
      loop
        select count(*) into v_group_count
        from jsonb_array_elements_text(v_selected) selected(id)
        join public.product_modifier_options mo on mo.id=selected.id::uuid
          and mo.group_id=v_group.id and mo.is_active
          and mo.tenant_id=new.tenant_id and mo.branch_id=new.branch_id;
        if (v_group.is_required and v_group_count = 0)
          or (v_group_count > 0 and v_group_count <
              case when v_group.is_required then greatest(1,v_group.min_select)
                   else v_group.min_select end)
          or v_group_count > v_group.max_select
          or (v_group.selection_type='single' and v_group_count>1)
        then
          raise exception 'INVALID_NATIVE_MODIFIER_GROUP:%',v_group.id;
        end if;
      end loop;
      if v_kind='special' and v_special_price is null then
        raise exception 'SPECIAL_PRICE_NOT_CONFIGURED';
      end if;
      v_expected := round((
        case when v_kind='special' then v_special_price else v_catalog_price end
      ) + v_delta, 2);
      if v_expected is null or v_expected < 0
        or new.unit_price is null
        or abs(round(new.unit_price::numeric,2)-v_expected) > 0.009
      then
        raise exception 'UNTRUSTED_NATIVE_MODIFIER_PRICE:%',new.product_id;
      end if;
      new.unit_price := v_expected;
    else
      -- Existing Web/tablet sales use regular or exact configured special price.
      if new.unit_price is null or (
        abs(round(new.unit_price::numeric,2)-round(v_catalog_price::numeric,2)) > 0.01
        and (v_special_price is null or
          abs(round(new.unit_price::numeric,2)-v_special_price) > 0.01)
      ) then
        raise exception 'UNTRUSTED_UNIT_PRICE:%', new.product_id;
      end if;
      new.unit_price := round(new.unit_price::numeric,2);
    end if;
    new.line_total := round(new.unit_price * new.quantity, 2);
  else
    if new.unit_price is null or new.unit_price < 0 then
      raise exception 'INVALID_ITEM_UNIT_PRICE';
    end if;
    new.unit_price := round(new.unit_price::numeric, 2);
    new.line_total := round(new.unit_price * new.quantity, 2);
  end if;

  return new;
end;
$function$;

-- First release slice: cash, explicit disabled tax, no discounts, no buyer
-- or credit, no transfer evidence. Use existing create/payment RPCs atomically.
-- This invoker function is owner-only and dormant until separate reviewed
-- activation, retention, lock and privilege migrations. No grants here.
create function public.rw_checkout_cash_v1(p_tenant uuid,p_branch uuid,p_actor uuid,p_session uuid,p_request uuid,p_lines jsonb,p_expected_minor bigint,p_received_minor bigint,p_price_mode text,p_policy uuid,p_policy_revision text)
returns jsonb language plpgsql volatile security invoker set search_path=pg_catalog,public,app set lock_timeout='3s' as $writer$
declare s public.pos_sessions%rowtype;rel public.rw_checkout_release%rowtype;q public.rw_checkout_quotes%rowtype;t public.rw_checkout_tenders%rowtype;
 p public.products%rowtype;stock public.ingredients%rowtype;tax public.tenant_tax_settings%rowtype;recipe public.recipes%rowtype;
 item jsonb;pid uuid;qty numeric;mult numeric;base numeric;retail numeric;wholesale numeric;minimum numeric;selected numeric;
 cost numeric;gross numeric:=0;prepared jsonb:='[]';canonical jsonb:='[]';fiscal_lines jsonb:='[]';items jsonb:='[]';seller jsonb;fiscal jsonb;tender jsonb;
 k text:='rw-live:'||p_request::text;group_key text:='rw-live-cash:'||p_request::text;h text;oid uuid;created record;paid record;line_count int;
begin
 -- Hard fence: existing migration prevents any row, not just disabled flags.
 if p_tenant is null or p_branch is null or p_actor is null or p_session is null or p_request is null or p_policy is null or p_policy_revision is null or p_price_mode is null or p_price_mode not in ('retail','wholesale') or p_expected_minor is null or p_received_minor is null or p_expected_minor not between 1 and 999999999999 or p_received_minor not between p_expected_minor and 999999999999 or jsonb_typeof(p_lines) is distinct from 'array' then raise exception 'RW_LIVE_INVALID_REQUEST';end if;
 if jsonb_array_length(p_lines) not between 1 and 100 then raise exception 'RW_LIVE_INVALID_REQUEST';end if;
 perform pg_advisory_xact_lock(hashtextextended('rw-checkout-lifecycle-v1:'||p_tenant::text,0));
 select * into rel from public.rw_checkout_release where tenant_id=p_tenant and branch_id=p_branch for share;
 if not found or not rel.checkout_enabled or not rel.payment_enabled or rel.document_enabled or rel.print_enabled then raise exception 'RW_CHECKOUT_NOT_RELEASED';end if;
 -- Lock the existing tenant key before contract reads. The verified live
 -- contract FK requires a key-share lock on this tenant for new inserts.
 -- Existing contract/role/scope mutations must also wait on the rows below.
 perform 1 from public.tenants where id=p_tenant and is_active for update;
 if not found then raise exception 'RW_LIVE_TENANT_DENIED';end if;
 perform 1 from public.branches where id=p_branch and tenant_id=p_tenant and is_active for share;
 if not found then raise exception 'RW_LIVE_BRANCH_DENIED';end if;
 perform 1 from public.tenant_subscription_contracts where tenant_id=p_tenant for share;
 perform 1 from public.subscription_packages pkg where exists(select 1 from public.tenant_subscription_contracts c where c.tenant_id=p_tenant and c.package_id=pkg.id) order by pkg.id for share;
 perform public.rw_require_live_actor_v1(p_tenant,p_branch,p_actor,false);
 -- Existing helper accepts trial and uses transaction-start now(). For a
 -- Primary cash sale require exactly one currently active paid contract.
 if (select count(*) from public.tenant_subscription_contracts c where c.tenant_id=p_tenant and c.status in ('active','trial') and (c.ended_at is null or c.ended_at>clock_timestamp()))<>1
 or not exists(select 1 from public.tenant_subscription_contracts c where c.tenant_id=p_tenant and c.status='active' and (c.ended_at is null or c.ended_at>clock_timestamp()))
 then raise exception 'RW_LIVE_CONTRACT_DENIED';end if;
 perform 1 from public.tenant_data_lifecycle where tenant_id=p_tenant and data_home='primary' and desired_data_home='primary' and lifecycle_status='active' and migration_status in ('idle','complete') and not access_locked and lock_reason is null for share;
 if not found then raise exception 'RW_LIVE_DATA_HOME_DENIED';end if;
 perform 1 from public.rw_live_branch_release where tenant_id=p_tenant and branch_id=p_branch and stage='readiness' for share;
 if not found then raise exception 'RW_LIVE_NOT_ENROLLED';end if;
 select * into s from public.pos_sessions where id=p_session and tenant_id=p_tenant and branch_id=p_branch and user_id=p_actor and status='active' and revoked_at is null and expires_at>clock_timestamp() for share;
 if not found or s.role not in ('owner','manager') or s.device_id is null or s.shift_id is null or coalesce(btrim(s.device_code),'')='' then raise exception 'RW_LIVE_SESSION_DENIED';end if;
 perform 1 from public.user_branch_roles where tenant_id=p_tenant and branch_id=p_branch and user_id=p_actor and role::text=s.role for share;
 if not found or (select count(*) from public.user_branch_roles where tenant_id=p_tenant and branch_id=p_branch and user_id=p_actor)<>1 then raise exception 'RW_LIVE_ROLE_DENIED';end if;
 perform 1 from public.users_profiles where id=p_actor and is_active for share;
 if not found then raise exception 'RW_LIVE_ACTOR_DENIED';end if;
 perform 1 from public.branch_devices where id=s.device_id and tenant_id=p_tenant and branch_id=p_branch and device_code=s.device_code and status='active' and is_active and not is_locked for share;
 if not found then raise exception 'RW_LIVE_DEVICE_DENIED';end if;
 perform 1 from public.pos_user_device_scopes where tenant_id=p_tenant and branch_id=p_branch and user_id=p_actor for share;
 if (select count(*) from public.pos_user_device_scopes where tenant_id=p_tenant and branch_id=p_branch and user_id=p_actor)<>1 or not exists(select 1 from public.pos_user_device_scopes where tenant_id=p_tenant and branch_id=p_branch and user_id=p_actor and ((scope_mode='all_devices' and device_id is null) or (scope_mode='single_device' and device_id=s.device_id))) then raise exception 'RW_LIVE_DEVICE_SCOPE_DENIED';end if;
 perform 1 from public.shifts where id=s.shift_id and tenant_id=p_tenant and branch_id=p_branch and device_code=s.device_code and status='open' for share;
 if not found then raise exception 'RW_LIVE_SHIFT_DENIED';end if;
 perform 1 from public.tenant_subscription_runtime where tenant_id=p_tenant and lifecycle_status='active' and not access_locked and lock_reason is null and expires_at>clock_timestamp() for share;
 if not found then raise exception 'RW_LIVE_SUBSCRIPTION_DENIED';end if;
 h:=encode(sha256(convert_to(jsonb_build_array(p_tenant,p_branch,p_actor,p_session,s.device_id,s.shift_id,p_request,p_lines,p_expected_minor,p_received_minor,p_price_mode,p_policy,p_policy_revision)::text,'UTF8')),'hex');
 select * into q from public.rw_checkout_quotes where tenant_id=p_tenant and branch_id=p_branch and request_id=p_request;
 if found then
  select * into strict t from public.rw_checkout_tenders where tenant_id=p_tenant and branch_id=p_branch and request_id=p_request;
  if q.request_hash<>h or q.actor_id<>p_actor or q.session_id<>p_session or q.device_id<>s.device_id or q.shift_id<>s.shift_id or q.payable_minor<>p_expected_minor or t.cash_minor<>p_expected_minor or t.received_minor<>p_received_minor or t.transfer_minor<>0 then raise exception 'RW_LIVE_REPLAY_CONFLICT';end if;
  tender:=jsonb_build_object('cashReceivedMinor',p_received_minor,'changeMinor',p_received_minor-p_expected_minor,'lines',jsonb_build_array(jsonb_build_object('method','cash','amountMinor',p_expected_minor)));
  if q.payload is distinct from p_lines or q.price_mode<>p_price_mode or q.policy_id<>p_policy or q.policy_revision<>p_policy_revision
  or q.vat_mode<>'disabled' or q.rate_bps<>0 or q.gross_minor<>p_expected_minor or q.net_minor<>p_expected_minor or q.discount_minor<>0 or q.vat_minor<>0
  or t.payment_group_key<>group_key or t.change_minor<>p_received_minor-p_expected_minor or t.snapshot is distinct from tender or t.tender_hash<>encode(sha256(convert_to(tender::text,'UTF8')),'hex')
  or not exists(select 1 from public.rw_checkout_document_identity x where x.tenant_id=p_tenant and x.branch_id=p_branch and x.request_id=p_request and x.buyer_snapshot is null and x.identity_hash=encode(sha256(convert_to(jsonb_build_array(x.seller_snapshot,x.buyer_snapshot,x.item_snapshot)::text,'UTF8')),'hex'))
  then raise exception 'RW_LIVE_REPLAY_RECONCILIATION';end if;
  oid:=q.order_id;
  if not exists(select 1 from public.orders o where o.id=oid and o.tenant_id=p_tenant and o.branch_id=p_branch and o.request_id=k and o.status='completed' and o.pos_session_id=p_session and o.cashier_user_id=p_actor and o.shift_id=s.shift_id and o.grand_total*100=p_expected_minor and o.paid_total*100=p_expected_minor and o.tax_total=0 and o.cash_received*100=p_received_minor and o.change_amount*100=p_received_minor-p_expected_minor and o.metadata->'rw_fiscal_snapshot'=q.fiscal_snapshot)
   or (select count(*) from public.payments x where x.tenant_id=p_tenant and x.branch_id=p_branch and x.order_id=oid)<>1
   or not exists(select 1 from public.payments x where x.tenant_id=p_tenant and x.branch_id=p_branch and x.order_id=oid and x.method='cash' and x.amount*100=p_expected_minor and x.request_group_id=group_key and x.pos_session_id=p_session and x.shift_id=s.shift_id and x.status='paid')
   or not exists(select 1 from public.rw_checkout_document_identity x where x.tenant_id=p_tenant and x.branch_id=p_branch and x.request_id=p_request)
   or (select count(*) from public.rw_checkout_quote_lines x where x.tenant_id=p_tenant and x.branch_id=p_branch and x.request_id=p_request)<>jsonb_array_length(p_lines)
   or (select count(*) from public.order_items x where x.tenant_id=p_tenant and x.branch_id=p_branch and x.order_id=oid)<>jsonb_array_length(p_lines)
   or (select count(*) from public.stock_movements x where x.tenant_id=p_tenant and x.branch_id=p_branch and x.ref_table='orders' and x.ref_id=oid and x.movement_type='sale_deduction')<>jsonb_array_length(p_lines)
   or exists(select 1 from public.rw_checkout_quote_lines l where l.tenant_id=p_tenant and l.branch_id=p_branch and l.request_id=p_request and
    ((select count(*) from public.order_items x where x.tenant_id=p_tenant and x.branch_id=p_branch and x.order_id=oid and x.product_id=l.product_id and x.quantity=l.base_quantity and x.unit_price*100=l.unit_minor and x.line_total*100=l.gross_minor)<>1
     or (select count(*) from public.stock_movements x where x.tenant_id=p_tenant and x.branch_id=p_branch and x.ref_table='orders' and x.ref_id=oid and x.ingredient_id=l.ingredient_id and x.movement_type='sale_deduction' and x.quantity_delta=-l.base_quantity)<>1))
  then raise exception 'RW_LIVE_REPLAY_RECONCILIATION';end if;
  if s.expires_at<=clock_timestamp() or not exists(select 1 from public.tenant_subscription_runtime where tenant_id=p_tenant and expires_at>clock_timestamp()) or not exists(select 1 from public.tenant_subscription_contracts c where c.tenant_id=p_tenant and c.status='active' and (c.ended_at is null or c.ended_at>clock_timestamp())) then raise exception 'RW_LIVE_AUTHORIZATION_EXPIRED';end if;
  return jsonb_build_object('requestId',p_request,'orderId',oid,'paidMinor',p_expected_minor,'changeMinor',p_received_minor-p_expected_minor,'duplicate',true);
 end if;
 if exists(select 1 from public.orders where tenant_id=p_tenant and branch_id=p_branch and request_id=k) then raise exception 'RW_LIVE_UNLINKED_ORDER';end if;
 select * into tax from public.tenant_tax_settings where id=p_policy and tenant_id=p_tenant and branch_id=p_branch and is_enabled=false and calculation_base='net_after_discount' for share;
 if not found or tax.updated_at is distinct from p_policy_revision::timestamptz then raise exception 'RW_LIVE_TAX_POLICY_DENIED';end if;
 if (select count(*) from public.tenant_tax_settings where tenant_id=p_tenant and branch_id=p_branch)<>1 then raise exception 'RW_LIVE_TAX_POLICY_DENIED';end if;
 for item in select value from jsonb_array_elements(p_lines) loop
  if jsonb_typeof(item) is distinct from 'object' or not(item ?& array['product_id','unit','quantity','revision']) or item-array['product_id','unit','quantity','revision']<>'{}'::jsonb or jsonb_typeof(item->'product_id') is distinct from 'string' or jsonb_typeof(item->'revision') is distinct from 'string' or jsonb_typeof(item->'quantity') is distinct from 'number' or coalesce(item->>'unit','') not in ('piece','pack','carton') then raise exception 'RW_LIVE_INVALID_LINE';end if;
 end loop;
 if (select count(distinct (x->>'product_id')::uuid) from jsonb_array_elements(p_lines) x)<>jsonb_array_length(p_lines) then raise exception 'RW_LIVE_DUPLICATE_PRODUCT';end if;
 for item in select value from jsonb_array_elements(p_lines) order by (value->>'product_id')::uuid loop
  pid:=(item->>'product_id')::uuid;qty:=(item->>'quantity')::numeric;
  if qty<>trunc(qty) or qty not between 1 and 999999999 then raise exception 'RW_LIVE_INVALID_LINE';end if;
  select * into p from public.products where id=pid and tenant_id=p_tenant and branch_id=p_branch and is_active and deleted_at is null and stock_deduction_mode='recipe_deduction' for update;
  if not found or p.updated_at is distinct from (item->>'revision')::timestamptz then raise exception 'RW_LIVE_CATALOG_CONFLICT';end if;
  if exists(select 1 from public.product_modifier_groups where tenant_id=p_tenant and branch_id=p_branch and product_id=pid and is_active) then raise exception 'RW_LIVE_MODIFIER_UNSUPPORTED';end if;
  retail:=p.price*100;wholesale:=null;minimum:=null;mult:=1;
  if retail<>trunc(retail) or retail not between 1 and 999999999999 then raise exception 'RW_LIVE_INVALID_PRICE';end if;
  if jsonb_typeof(p.metadata->'rw_wholesale_price')='number' and jsonb_typeof(p.metadata->'rw_wholesale_min_pieces')='number' then
   wholesale:=(p.metadata->>'rw_wholesale_price')::numeric*100;minimum:=(p.metadata->>'rw_wholesale_min_pieces')::numeric;
   if wholesale<>trunc(wholesale) or wholesale not between 1 and retail or minimum<>trunc(minimum) or minimum not between 1 and 999999999 then raise exception 'RW_LIVE_INVALID_PRICE';end if;
  elsif coalesce(jsonb_typeof(p.metadata->'rw_wholesale_price'),'null')<>'null' or coalesce(jsonb_typeof(p.metadata->'rw_wholesale_min_pieces'),'null')<>'null' then raise exception 'RW_LIVE_INVALID_PRICE';end if;
  if item->>'unit'<>'piece' then
   if jsonb_typeof(p.metadata->(case when item->>'unit'='pack' then 'rw_pack_pieces' else 'rw_carton_pieces' end)) is distinct from 'number' then raise exception 'RW_LIVE_UNIT_UNSUPPORTED';end if;
   mult:=(p.metadata->>(case when item->>'unit'='pack' then 'rw_pack_pieces' else 'rw_carton_pieces' end))::numeric;
  end if;
  if mult<>trunc(mult) or mult not between 1 and 999999999 then raise exception 'RW_LIVE_UNIT_UNSUPPORTED';end if;
  base:=qty*mult;if base>999999999 then raise exception 'RW_LIVE_QUANTITY_OVERFLOW';end if;
  selected:=case when p_price_mode='wholesale' and wholesale is not null and base>=minimum then wholesale else retail end;
  select * into recipe from public.recipes where tenant_id=p_tenant and branch_id=p_branch and product_id=pid and quantity_per_item=1 and not applies_when_takeaway_only for share;
  if not found or (select count(*) from public.recipes where product_id=pid)<>1 or (select count(*) from public.recipes where ingredient_id=recipe.ingredient_id)<>1 then raise exception 'RW_LIVE_STOCK_MAPPING';end if;
  select * into stock from public.ingredients where id=recipe.ingredient_id and tenant_id=p_tenant and branch_id=p_branch and base_unit='piece' and name like 'STOCK:%' for update;
  if not found or stock.quantity_on_hand<>trunc(stock.quantity_on_hand) or stock.quantity_on_hand<base or stock.avg_unit_cost is null or stock.avg_unit_cost<0 then raise exception 'RW_LIVE_INSUFFICIENT_STOCK';end if;
  cost:=round(base*stock.avg_unit_cost*100);gross:=gross+base*selected;
  if cost>999999999999 or gross>999999999999 then raise exception 'RW_LIVE_AMOUNT_OVERFLOW';end if;
  insert into app.rw_cash_price_permits_v1 values(p_tenant,p_branch,k,txid_current(),p_actor,s.shift_id,rel.revision,pid,p.updated_at,base::bigint,selected::bigint);
  prepared:=prepared||jsonb_build_array(jsonb_build_object('id',pid,'ingredient',stock.id,'revision',p.updated_at,'unit',item->>'unit','quantity',qty,'mult',mult,'base',base,'price',selected,'gross',base*selected,'cogs',cost));
  canonical:=canonical||jsonb_build_array(jsonb_build_object('product_id',pid,'quantity',base,'unit_price',selected/100));
  fiscal_lines:=fiscal_lines||jsonb_build_array(jsonb_build_object('id',pid,'grossMinor',base*selected,'lineDiscountMinor',0,'billDiscountMinor',0,'netBeforeTaxMinor',base*selected,'vatMinor',0,'grandTotalMinor',base*selected));
  items:=items||jsonb_build_array(jsonb_build_object('id',pid,'name',p.name,'sku',p.sku,'unit',item->>'unit','quantity',qty,'piecesPerUnit',mult,'baseQuantity',base,'unitMinor',selected));
 end loop;
 if gross<>p_expected_minor then raise exception 'RW_LIVE_QUOTE_CONFLICT';end if;
 select jsonb_build_object('display_name',coalesce(nullif(btrim(shop.display_name),''),shop.name),'branch_name',branch.name,'address',shop.company_address) into strict seller from public.tenants shop join public.branches branch on branch.tenant_id=shop.id where shop.id=p_tenant and branch.id=p_branch and shop.is_active and branch.is_active for share of shop,branch;
 if coalesce(btrim(seller->>'display_name'),'')='' or coalesce(btrim(seller->>'branch_name'),'')='' then raise exception 'RW_LIVE_IDENTITY_REQUIRED';end if;
 fiscal:=jsonb_build_object('policyId',p_policy,'revision',p_policy_revision,'vat',jsonb_build_object('mode','disabled','rateBps',0),'subtotalMinor',gross,'lineDiscountMinor',0,'billDiscountMinor',0,'discountMinor',0,'discountedMinor',gross,'taxableBaseMinor',0,'netBeforeTaxMinor',gross,'vatMinor',0,'grandTotalMinor',gross,'canonicalSubtotalMinor',gross,'canonicalDiscountMinor',0,'lines',fiscal_lines);
 select * into strict created from public.create_pos_order_tx(p_tenant,p_branch,s.shift_id,p_actor,'takeaway','pos',null,null,null,null,gross/100,0,0,p_items=>canonical,p_request_id=>k);
 if created.duplicate_request then raise exception 'RW_LIVE_UNLINKED_ORDER';end if;oid:=created.order_id;
 if (select count(*) from public.order_items where tenant_id=p_tenant and branch_id=p_branch and order_id=oid)<>jsonb_array_length(prepared)
 or (select count(*) from public.stock_movements where tenant_id=p_tenant and branch_id=p_branch and ref_table='orders' and ref_id=oid and movement_type='sale_deduction')<>jsonb_array_length(prepared)
 or exists(select 1 from jsonb_array_elements(prepared) x where
  (select count(*) from public.order_items i where i.tenant_id=p_tenant and i.branch_id=p_branch and i.order_id=oid and i.product_id=(x->>'id')::uuid and i.quantity=(x->>'base')::numeric and i.unit_price*100=(x->>'price')::numeric and i.line_total*100=(x->>'gross')::numeric)<>1
  or (select count(*) from public.stock_movements m where m.tenant_id=p_tenant and m.branch_id=p_branch and m.ref_table='orders' and m.ref_id=oid and m.ingredient_id=(x->>'ingredient')::uuid and m.movement_type='sale_deduction' and m.quantity_delta=-(x->>'base')::numeric)<>1)
 then raise exception 'RW_LIVE_STOCK_RECONCILIATION';end if;
 update public.orders set pos_session_id=p_session,device_code=s.device_code,cashier_user_id=p_actor,cash_received=p_received_minor::numeric/100,change_amount=(p_received_minor-p_expected_minor)::numeric/100,metadata=metadata||jsonb_build_object('rw_fiscal_snapshot',fiscal) where id=oid and tenant_id=p_tenant and branch_id=p_branch and status='queued' and subtotal*100=gross and grand_total*100=gross and tax_total=0;
 if not found then raise exception 'RW_LIVE_ORDER_RECONCILIATION';end if;
 select * into strict paid from public.complete_pos_payment_tx(p_tenant,p_branch,oid,p_actor,jsonb_build_array(jsonb_build_object('method','cash','amount',gross/100)),group_key);
 if paid.duplicate_request or paid.total_paid*100<>gross or paid.order_status<>'completed' then raise exception 'RW_LIVE_PAYMENT_RECONCILIATION';end if;
 update public.payments set pos_session_id=p_session,shift_id=s.shift_id where tenant_id=p_tenant and branch_id=p_branch and order_id=oid and method='cash' and amount*100=gross and request_group_id=group_key and status='paid';
 get diagnostics line_count=row_count;if line_count<>1 or (select count(*) from public.payments where tenant_id=p_tenant and branch_id=p_branch and order_id=oid)<>1 then raise exception 'RW_LIVE_PAYMENT_RECONCILIATION';end if;
 insert into public.rw_checkout_quotes(tenant_id,branch_id,request_id,order_id,actor_id,session_id,device_id,shift_id,release_revision,price_mode,request_hash,payload,vat_mode,rate_bps,policy_id,policy_revision,gross_minor,discount_minor,net_minor,vat_minor,payable_minor,fiscal_snapshot) values(p_tenant,p_branch,p_request,oid,p_actor,p_session,s.device_id,s.shift_id,rel.revision,p_price_mode,h,p_lines,'disabled',0,p_policy,p_policy_revision,gross::bigint,0,gross::bigint,0,gross::bigint,fiscal);
 insert into public.rw_checkout_quote_lines select p_tenant,p_branch,p_request,(x->>'id')::uuid,(x->>'ingredient')::uuid,(x->>'revision')::timestamptz,x->>'unit',(x->>'quantity')::numeric::bigint,(x->>'mult')::numeric::bigint,(x->>'base')::numeric::bigint,(x->>'price')::numeric::bigint,(x->>'gross')::numeric::bigint,0,0,(x->>'gross')::numeric::bigint,0,(x->>'gross')::numeric::bigint,(x->>'cogs')::numeric::bigint from jsonb_array_elements(prepared) x;
 tender:=jsonb_build_object('cashReceivedMinor',p_received_minor,'changeMinor',p_received_minor-p_expected_minor,'lines',jsonb_build_array(jsonb_build_object('method','cash','amountMinor',p_expected_minor)));
 insert into public.rw_checkout_tenders values(p_tenant,p_branch,p_request,group_key,encode(sha256(convert_to(tender::text,'UTF8')),'hex'),p_expected_minor,0,p_received_minor,p_received_minor-p_expected_minor,tender);
 insert into public.rw_checkout_document_identity(tenant_id,branch_id,request_id,seller_snapshot,item_snapshot,identity_hash) values(p_tenant,p_branch,p_request,seller,items,encode(sha256(convert_to(jsonb_build_array(seller,null,items)::text,'UTF8')),'hex'));
 delete from app.rw_cash_price_permits_v1 where tenant_id=p_tenant and branch_id=p_branch and request_key=k and transaction_id=txid_current();
 get diagnostics line_count=row_count;if line_count<>jsonb_array_length(prepared) then raise exception 'RW_LIVE_PERMIT_RECONCILIATION';end if;
 -- Actual authorization rows are locked; the existing contract FK and
 -- scoped unique role/device keys are required assumptions. Other destructive
 -- paths and cross-module lock order still require independent review.
 perform public.rw_require_live_actor_v1(p_tenant,p_branch,p_actor,false);
 if s.expires_at<=clock_timestamp() or not exists(select 1 from public.tenant_subscription_runtime where tenant_id=p_tenant and expires_at>clock_timestamp()) or not exists(select 1 from public.tenant_subscription_contracts c where c.tenant_id=p_tenant and c.status='active' and (c.ended_at is null or c.ended_at>clock_timestamp())) then raise exception 'RW_LIVE_AUTHORIZATION_EXPIRED';end if;
 return jsonb_build_object('requestId',p_request,'orderId',oid,'paidMinor',p_expected_minor,'changeMinor',p_received_minor-p_expected_minor,'duplicate',false);
end $writer$;
revoke all on function public.rw_checkout_cash_v1(uuid,uuid,uuid,uuid,uuid,jsonb,bigint,bigint,text,uuid,text) from public,anon,authenticated,service_role;
do $acl$ begin
 if has_function_privilege('service_role','public.rw_checkout_cash_v1(uuid,uuid,uuid,uuid,uuid,jsonb,bigint,bigint,text,uuid,text)','execute') or has_function_privilege('authenticated','public.rw_checkout_cash_v1(uuid,uuid,uuid,uuid,uuid,jsonb,bigint,bigint,text,uuid,text)','execute') or has_function_privilege('anon','public.rw_checkout_cash_v1(uuid,uuid,uuid,uuid,uuid,jsonb,bigint,bigint,text,uuid,text)','execute') then raise exception 'RW_WRITER_EXECUTE_LEAK';end if;
end $acl$;
