-- Candidate only, installed exclusively in rw_warehouse_test.
begin;
do $guard$ begin if current_database()<>'rw_warehouse_test' then raise exception 'DISPOSABLE_DATABASE_REQUIRED';end if;end $guard$;
-- Accept scale-bearing integral JSON numbers, never round fractional satang.
create function public.rw_finance_exact_minor_candidate(p_value jsonb)
returns bigint language plpgsql immutable security invoker set search_path=pg_catalog as $minor$
declare n numeric;
begin
 if jsonb_typeof(p_value) is distinct from 'number' then raise exception 'RW_FINANCE_INVALID_MINOR';end if;
 n:=(p_value#>>'{}')::numeric;
 if n<0 or n>999999999999 or n<>trunc(n) then raise exception 'RW_FINANCE_INVALID_MINOR';end if;
 return n::bigint;
end $minor$;
revoke all on function public.rw_finance_exact_minor_candidate(jsonb) from public,anon,authenticated;
grant execute on function public.rw_finance_exact_minor_candidate(jsonb) to service_role;
-- Synthetic policy projection only: not tenant_tax_settings, not a live migration.
create table public.rw_canonical_test_fiscal_policy (
 id uuid primary key,tenant_id uuid not null references public.tenants(id),branch_id uuid references public.branches(id),
 revision bigint not null check(revision>0),vat_mode text not null check(vat_mode in ('disabled','inclusive','exclusive')),
 rate_bps integer not null check(rate_bps between 0 and 10000),max_discount_bps integer not null check(max_discount_bps between 0 and 10000),
 check((vat_mode='disabled')=(rate_bps=0))
);
create unique index rw_test_fiscal_tenant on public.rw_canonical_test_fiscal_policy(tenant_id) where branch_id is null;
create unique index rw_test_fiscal_branch on public.rw_canonical_test_fiscal_policy(tenant_id,branch_id) where branch_id is not null;
alter table public.rw_canonical_test_fiscal_policy enable row level security;
revoke all on public.rw_canonical_test_fiscal_policy from public,anon,authenticated,service_role;
-- Row locking requires UPDATE privilege; grant only the nonfinancial revision column in the disposable fixture.
grant select,update(revision) on public.rw_canonical_test_fiscal_policy to service_role;
grant update(subtotal,discount_amount,tax_total,total_amount,grand_total,metadata) on public.orders to service_role;

create function public.rw_fiscal_discount_test(p_base numeric,p_discount jsonb)
returns numeric language plpgsql immutable security invoker set search_path=pg_catalog,public as $discount$
declare n numeric;
begin
 if p_discount is null or p_discount='null'::jsonb then return 0;end if;
 if jsonb_typeof(p_discount) is distinct from 'object' then raise exception 'RW_FISCAL_INVALID_DISCOUNT';end if;
 if p_discount->>'kind'='amount' and p_discount ?& array['kind','minor'] and p_discount-array['kind','minor']='{}'::jsonb and jsonb_typeof(p_discount->'minor')='number' then
  n:=(p_discount->>'minor')::numeric;
 elsif p_discount->>'kind'='percent' and p_discount ?& array['kind','bps'] and p_discount-array['kind','bps']='{}'::jsonb and jsonb_typeof(p_discount->'bps')='number' then
  n:=(p_discount->>'bps')::numeric;
  if n<>trunc(n) or n not between 0 and 10000 then raise exception 'RW_FISCAL_INVALID_RATE';end if;
  n:=round(p_base*n/10000);
 else raise exception 'RW_FISCAL_INVALID_DISCOUNT';end if;
 if n<>trunc(n) or n<0 or n>p_base then raise exception 'RW_FISCAL_DISCOUNT_EXCEEDS_BASE';end if;
 return n;
end $discount$;

create function public.rw_fiscal_snapshot_test(p_tenant uuid,p_branch uuid,p_prepared jsonb,p_request jsonb)
returns jsonb language plpgsql security invoker set search_path=pg_catalog,public as $fiscal$
declare policy public.rw_canonical_test_fiscal_policy%rowtype; vm text:='disabled'; rate numeric:=0; cap numeric:=0;
 discounts jsonb:='{}'; bill numeric; gross numeric; line_cut numeric; discounted numeric; tax numeric; net numeric; due numeric; canonical_sub numeric; canonical_cut numeric; details jsonb;
begin
 if current_database()<>'rw_warehouse_test' then raise exception 'DISPOSABLE_DATABASE_REQUIRED';end if;
 select * into policy from public.rw_canonical_test_fiscal_policy
 where tenant_id=p_tenant and (branch_id=p_branch or branch_id is null)
 order by (branch_id is not null) desc limit 1 for share;
 if found then
  if p_request is null or jsonb_typeof(p_request) is distinct from 'object' or not(p_request ?& array['policy_id','revision','bill_discount','line_discounts'])
  or p_request-array['policy_id','revision','bill_discount','line_discounts']<>'{}'::jsonb
  or jsonb_typeof(p_request->'policy_id') is distinct from 'string' or jsonb_typeof(p_request->'revision') is distinct from 'number'
  or p_request->>'policy_id' is distinct from policy.id::text or (p_request->>'revision')::numeric is distinct from policy.revision::numeric
  then raise exception 'RW_FISCAL_POLICY_CONFLICT';end if;
  vm:=policy.vat_mode;rate:=policy.rate_bps;cap:=policy.max_discount_bps;
  discounts:=p_request->'line_discounts';
  if jsonb_typeof(discounts) is distinct from 'object' then raise exception 'RW_FISCAL_INVALID_DISCOUNT';end if;
  if exists(select 1 from jsonb_object_keys(discounts) d(k) where not exists(select 1 from jsonb_array_elements(p_prepared) x where x->>'product_id'=d.k)) then raise exception 'RW_FISCAL_UNKNOWN_LINE';end if;
 elsif p_request is not null then raise exception 'RW_FISCAL_POLICY_REQUIRED';end if;
 select sum((x->>'base')::numeric*(x->>'price')::numeric),
 sum(public.rw_fiscal_discount_test((x->>'base')::numeric*(x->>'price')::numeric,discounts->(x->>'product_id')))
 into gross,line_cut from jsonb_array_elements(p_prepared) x;
 bill:=public.rw_fiscal_discount_test(gross-line_cut,p_request->'bill_discount');
 if (line_cut+bill)*10000>gross*cap then raise exception 'RW_FISCAL_DISCOUNT_LIMIT';end if;
 discounted:=gross-line_cut-bill;
 tax:=case vm when 'exclusive' then round(discounted*rate/10000) when 'inclusive' then round(discounted*rate/(10000+rate)) else 0 end;
 net:=case when vm='inclusive' then discounted-tax else discounted end;
 due:=net+tax;
 if due not between 1 and 999999999999 then raise exception 'RW_FISCAL_INVALID_PAYABLE';end if;
 -- Candidate projection for the legacy equation subtotal - discount + tax.
 -- Inclusive catalog gross and gross discount remain in the fiscal snapshot.
 canonical_sub:=case when vm='inclusive' then gross-round(gross*rate/(10000+rate)) else gross end;
 canonical_cut:=canonical_sub-net;
 if canonical_cut<0 then raise exception 'RW_FISCAL_INVALID_PROJECTION';end if;
 with raw as (
  select x->>'product_id' as id,(x->>'base')::numeric*(x->>'price')::numeric as amount,
   public.rw_fiscal_discount_test((x->>'base')::numeric*(x->>'price')::numeric,discounts->(x->>'product_id')) as cut
  from jsonb_array_elements(p_prepared) x
 ), weights as (
  select *,amount-cut as w,floor(bill*(amount-cut)/(gross-line_cut)) as share,
   row_number() over(order by mod(bill*(amount-cut),gross-line_cut) desc,id collate "C") as rank from raw
 ), allocated as (
  select *,share+case when rank<=bill-sum(share) over() then 1 else 0 end as bill_cut from weights
 ), tax_weights as (
  select *,w-bill_cut as n,floor(tax*(w-bill_cut)/discounted) as tax_share,
   row_number() over(order by mod(tax*(w-bill_cut),discounted) desc,id collate "C") as tax_rank from allocated
 ), tax_alloc as (
  select *,tax_share+case when tax_rank<=tax-sum(tax_share) over() then 1 else 0 end as line_tax from tax_weights
 )
 select jsonb_agg(jsonb_build_object('id',id,'grossMinor',amount,'lineDiscountMinor',cut,'billDiscountMinor',bill_cut,
  'netBeforeTaxMinor',case when vm='inclusive' then n-line_tax else n end,'vatMinor',line_tax,
  'grandTotalMinor',case when vm='exclusive' then n+line_tax else n end) order by id collate "C") into details from tax_alloc;
 return jsonb_build_object('policyId',policy.id,'revision',policy.revision,'vat',jsonb_build_object('mode',vm,'rateBps',rate),
  'subtotalMinor',gross,'lineDiscountMinor',line_cut,'billDiscountMinor',bill,'discountMinor',line_cut+bill,'discountedMinor',discounted,
  'taxableBaseMinor',case when vm='disabled' then 0 else net end,'netBeforeTaxMinor',net,'vatMinor',tax,'grandTotalMinor',due,
  'canonicalSubtotalMinor',canonical_sub,'canonicalDiscountMinor',canonical_cut,'checkoutEligible',true,'lines',details);
end $fiscal$;
revoke all on function public.rw_fiscal_discount_test(numeric,jsonb),public.rw_fiscal_snapshot_test(uuid,uuid,jsonb,jsonb) from public,anon,authenticated;
grant execute on function public.rw_fiscal_discount_test(numeric,jsonb),public.rw_fiscal_snapshot_test(uuid,uuid,jsonb,jsonb) to service_role;

create table public.rw_canonical_test_quotes (
 tenant_id uuid not null,branch_id uuid not null,request_key text not null,actor uuid not null,shift_id uuid not null,
 payload jsonb not null,total_minor bigint not null check(total_minor>0),price_mode text not null check(price_mode in ('retail','wholesale')),fiscal_request jsonb,fiscal_snapshot jsonb not null,primary key(tenant_id,branch_id,request_key)
);
create table public.rw_canonical_test_quote_lines (
 tenant_id uuid not null,branch_id uuid not null,request_key text not null,product_id uuid not null,ingredient_id uuid not null,
 revision timestamptz not null,base_quantity bigint not null check(base_quantity>0),unit_minor bigint not null check(unit_minor>0),
 cogs_minor bigint not null check(cogs_minor>=0),primary key(tenant_id,branch_id,request_key,product_id),
 foreign key(tenant_id,branch_id,request_key) references public.rw_canonical_test_quotes(tenant_id,branch_id,request_key)
);
create table public.rw_canonical_test_payment_links (
 tenant_id uuid not null,branch_id uuid not null,request_key text not null,order_id uuid not null,actor uuid not null,payload jsonb not null,
 primary key(tenant_id,branch_id,request_key),unique(tenant_id,branch_id,order_id)
);
alter table public.rw_canonical_test_quotes enable row level security;
alter table public.rw_canonical_test_quote_lines enable row level security;
alter table public.rw_canonical_test_payment_links enable row level security;
revoke all on public.rw_canonical_test_quotes,public.rw_canonical_test_quote_lines,public.rw_canonical_test_payment_links from public,anon,authenticated,service_role;
grant select,insert on public.rw_canonical_test_quotes,public.rw_canonical_test_quote_lines,public.rw_canonical_test_payment_links to service_role;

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

  -- RW candidate accepts only a locked, backend-generated immutable quote row.
  -- No metadata flag supplied by the browser grants this path.
  if exists(select 1 from public.rw_canonical_test_quotes q join public.orders o
    on o.tenant_id=q.tenant_id and o.branch_id=q.branch_id and o.request_id=q.request_key
    where o.id=new.order_id and q.tenant_id=new.tenant_id and q.branch_id=new.branch_id) then
    if current_database()<>'rw_warehouse_test' or tg_op<>'INSERT' or v_order_type<>'takeaway'
    or not exists(select 1 from public.rw_canonical_test_quote_lines l
      join public.rw_canonical_test_quotes q on q.tenant_id=l.tenant_id and q.branch_id=l.branch_id and q.request_key=l.request_key
      join public.orders o on o.tenant_id=q.tenant_id and o.branch_id=q.branch_id and o.request_id=q.request_key
      where o.id=new.order_id and o.tenant_id=new.tenant_id and o.branch_id=new.branch_id
      and l.product_id=new.product_id and l.base_quantity=new.quantity and l.unit_minor::numeric/100=new.unit_price
      and l.revision=(select p.updated_at from public.products p where p.id=new.product_id and p.tenant_id=new.tenant_id and p.branch_id=new.branch_id))
    then raise exception 'RW_CANONICAL_QUOTE_MISMATCH';end if;
    new.line_total:=round(new.quantity*new.unit_price,2);
    return new;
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


create function public.rw_canonical_create_test(p_tenant uuid,p_branch uuid,p_actor uuid,p_shift uuid,p_id uuid,p_lines jsonb,p_expected_minor bigint,p_price_mode text default 'wholesale',p_fiscal_request jsonb default null)
returns jsonb language plpgsql security invoker set search_path=pg_catalog,public as $create$
declare k text:='rw-test:'||p_id::text; q public.rw_canonical_test_quotes%rowtype; p public.products%rowtype; stock public.ingredients%rowtype;
 item jsonb; pid uuid; iid uuid; qty numeric; mult numeric; base numeric; retail numeric; wholesale numeric; minimum numeric; selected numeric;
 total numeric:=0; cost numeric; prepared jsonb:='[]'; canonical jsonb:='[]'; result record; o public.orders%rowtype; fiscal jsonb; due numeric;
begin
 if current_database()<>'rw_warehouse_test' then raise exception 'DISPOSABLE_DATABASE_REQUIRED';end if;
 perform public.rw_require_procurement_actor_candidate(p_tenant,p_branch,p_actor,false);
 if p_id is null or p_shift is null or p_expected_minor is null or p_expected_minor not between 1 and 999999999999
 or p_price_mode is null or p_price_mode not in ('retail','wholesale')
 or jsonb_typeof(p_lines) is distinct from 'array' then raise exception 'RW_INVALID_CHECKOUT';end if;
 if jsonb_array_length(p_lines) not between 1 and 100 then raise exception 'RW_INVALID_CHECKOUT';end if;
 perform pg_advisory_xact_lock(hashtextextended('rw-canonical:'||p_tenant::text||':'||p_branch::text||':'||k,0));
 select * into q from public.rw_canonical_test_quotes where tenant_id=p_tenant and branch_id=p_branch and request_key=k;
 if found then
  if q.actor<>p_actor or q.shift_id<>p_shift or q.payload<>p_lines or q.total_minor<>p_expected_minor or q.price_mode is distinct from p_price_mode or q.fiscal_request is distinct from p_fiscal_request then raise exception 'REQUEST_CONFLICT';end if;
  select * into o from public.orders where tenant_id=p_tenant and branch_id=p_branch and request_id=k;
  if not found then raise exception 'RW_CANONICAL_LINK_MISSING';end if;
  -- Reconcile persisted line/movement evidence, not today's stock balance.
  if o.shift_id<>q.shift_id or o.grand_total*100<>q.total_minor or o.tax_total*100<>(q.fiscal_snapshot->>'vatMinor')::numeric or o.subtotal*100<>(q.fiscal_snapshot->>'canonicalSubtotalMinor')::numeric or o.discount_amount*100<>(q.fiscal_snapshot->>'canonicalDiscountMinor')::numeric or o.gp_amount<>0 or o.total_amount*100<>q.total_minor or o.metadata->'rw_fiscal_snapshot' is distinct from q.fiscal_snapshot
  or (select count(*) from public.order_items where tenant_id=p_tenant and branch_id=p_branch and order_id=o.id)<>jsonb_array_length(q.payload)
  or (select count(*) from public.stock_movements where tenant_id=p_tenant and branch_id=p_branch and ref_table='orders' and ref_id=o.id and movement_type='sale_deduction')<>jsonb_array_length(q.payload)
  or (select count(*) from public.rw_canonical_test_quote_lines where tenant_id=p_tenant and branch_id=p_branch and request_key=k)<>jsonb_array_length(q.payload)
  or exists(select 1 from public.rw_canonical_test_quote_lines l where l.tenant_id=p_tenant and l.branch_id=p_branch and l.request_key=k
     and ((select count(*) from public.order_items i where i.tenant_id=p_tenant and i.branch_id=p_branch and i.order_id=o.id and i.product_id=l.product_id and i.quantity=l.base_quantity and i.unit_price*100=l.unit_minor and i.line_total*100=l.base_quantity*l.unit_minor)<>1
      or (select count(*) from public.stock_movements m where m.tenant_id=p_tenant and m.branch_id=p_branch and m.ref_table='orders' and m.ref_id=o.id and m.ingredient_id=l.ingredient_id and m.movement_type='sale_deduction' and m.quantity_delta=-l.base_quantity)<>1))
  then raise exception 'RW_CANONICAL_RECONCILIATION_FAILED';end if;
  return jsonb_build_object('order_id',o.id,'total_minor',q.total_minor,'duplicate',true);
 end if;
 perform 1 from public.shifts where id=p_shift and tenant_id=p_tenant and branch_id=p_branch and status='open' for share;
 if not found then raise exception 'SHIFT_NOT_OPEN';end if;
 -- Reject legacy or alternate writers reusing the candidate namespace.
 if exists(select 1 from public.orders where tenant_id=p_tenant and branch_id=p_branch and request_id=k) then raise exception 'REQUEST_CONFLICT';end if;
 for item in select value from jsonb_array_elements(p_lines) loop
  if jsonb_typeof(item) is distinct from 'object' or not(item ?& array['product_id','quantity','unit','revision'])
  or item-array['product_id','quantity','unit','revision']<>'{}'::jsonb
  or jsonb_typeof(item->'product_id') is distinct from 'string' or jsonb_typeof(item->'quantity') is distinct from 'number'
  or jsonb_typeof(item->'revision') is distinct from 'string' or coalesce(item->>'unit','') not in ('piece','pack','carton')
  or (item->>'product_id') !~* '^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$' then raise exception 'RW_INVALID_LINE';end if;
 end loop;
 if (select count(distinct (value->>'product_id')::uuid) from jsonb_array_elements(p_lines))<>jsonb_array_length(p_lines) then raise exception 'DUPLICATE_RW_PRODUCT';end if;
 for item in select value from jsonb_array_elements(p_lines) order by (value->>'product_id')::uuid loop
  pid:=(item->>'product_id')::uuid;qty:=(item->>'quantity')::numeric;
  if qty<>trunc(qty) or qty not between 1 and 999999999 then raise exception 'RW_INVALID_LINE';end if;
  select * into p from public.products where id=pid and tenant_id=p_tenant and branch_id=p_branch and is_active and deleted_at is null and stock_deduction_mode='recipe_deduction' for update;
  if not found then raise exception 'PRODUCT_NOT_FOUND';end if;
  if p.updated_at is distinct from (item->>'revision')::timestamptz then raise exception 'RW_PRICE_REVISION_CONFLICT';end if;
  if exists(select 1 from public.product_modifier_groups where tenant_id=p_tenant and branch_id=p_branch and product_id=pid and is_active) then raise exception 'RW_MODIFIER_NOT_SUPPORTED';end if;
  retail:=p.price*100;
  if retail<>trunc(retail) or retail not between 1 and 999999999999 then raise exception 'RW_INVALID_PRICE';end if;
  wholesale:=null;minimum:=null;
  if jsonb_typeof(p.metadata->'rw_wholesale_price')='number' and jsonb_typeof(p.metadata->'rw_wholesale_min_pieces')='number' then
   wholesale:=(p.metadata->>'rw_wholesale_price')::numeric*100;minimum:=(p.metadata->>'rw_wholesale_min_pieces')::numeric;
   if wholesale<>trunc(wholesale) or wholesale not between 1 and retail or minimum<>trunc(minimum) or minimum not between 1 and 999999999 then raise exception 'RW_INVALID_PRICE';end if;
  elsif coalesce(jsonb_typeof(p.metadata->'rw_wholesale_price'),'null')<>'null' or coalesce(jsonb_typeof(p.metadata->'rw_wholesale_min_pieces'),'null')<>'null' then raise exception 'RW_INVALID_PRICE';end if;
  mult:=1;
  if item->>'unit'<>'piece' then
   if jsonb_typeof(p.metadata->(case when item->>'unit'='pack' then 'rw_pack_pieces' else 'rw_carton_pieces' end)) is distinct from 'number' then raise exception 'RW_UNIT_NOT_CONFIGURED';end if;
   mult:=(p.metadata->>(case when item->>'unit'='pack' then 'rw_pack_pieces' else 'rw_carton_pieces' end))::numeric;
  end if;
  if mult<>trunc(mult) or mult not between 1 and 999999999 then raise exception 'RW_UNIT_NOT_CONFIGURED';end if;
  base:=qty*mult;
  if base>999999999 then raise exception 'RW_QUANTITY_OVERFLOW';end if;
  selected:=case when p_price_mode='wholesale' and wholesale is not null and base>=minimum then wholesale else retail end;
  select r.ingredient_id into iid from public.recipes r where r.tenant_id=p_tenant and r.branch_id=p_branch and r.product_id=pid and r.quantity_per_item=1 and not r.applies_when_takeaway_only;
  if not found or (select count(*) from public.recipes where product_id=pid)<>1 or (select count(*) from public.recipes where ingredient_id=iid)<>1 then raise exception 'AMBIGUOUS_STOCK_MAPPING';end if;
  select * into stock from public.ingredients where id=iid and tenant_id=p_tenant and branch_id=p_branch and base_unit='piece' and name like 'STOCK:%' for update;
  if not found or stock.quantity_on_hand<>trunc(stock.quantity_on_hand) or stock.quantity_on_hand<base or stock.avg_unit_cost<0 then raise exception 'INSUFFICIENT_STOCK';end if;
  cost:=round(base*stock.avg_unit_cost*100);total:=total+base*selected;
  if total>999999999999 or cost>999999999999 then raise exception 'RW_AMOUNT_OVERFLOW';end if;
  prepared:=prepared||jsonb_build_array(jsonb_build_object('product_id',pid,'ingredient_id',iid,'revision',p.updated_at,'base',base,'price',selected,'cost',cost,'stock_before',stock.quantity_on_hand));
  canonical:=canonical||jsonb_build_array(jsonb_build_object('product_id',pid,'quantity',base,'unit_price',selected/100));
 end loop;
 fiscal:=public.rw_fiscal_snapshot_test(p_tenant,p_branch,prepared,p_fiscal_request);
 -- Inclusive gross catalog lines and net canonical subtotal are reconciled by the scoped fiscal invariant candidate.
 due:=(fiscal->>'grandTotalMinor')::numeric;
 if due<>p_expected_minor then raise exception 'RW_QUOTE_TOTAL_MISMATCH';end if;
 insert into public.rw_canonical_test_quotes values(p_tenant,p_branch,k,p_actor,p_shift,p_lines,due::bigint,p_price_mode,p_fiscal_request,fiscal);
 insert into public.rw_canonical_test_quote_lines
 select p_tenant,p_branch,k,(x->>'product_id')::uuid,(x->>'ingredient_id')::uuid,(x->>'revision')::timestamptz,(x->>'base')::numeric::bigint,(x->>'price')::numeric::bigint,(x->>'cost')::numeric::bigint from jsonb_array_elements(prepared) x;
 select * into strict result from public.create_pos_order_tx(p_tenant,p_branch,p_shift,p_actor,'takeaway','pos',null,null,null,null,total/100,0,0,p_items=>canonical,p_request_id=>k);
 if result.duplicate_request then raise exception 'RW_UNLINKED_CANONICAL_REPLAY';end if;
 -- Captured create RPC has no tax parameter. Finalize within this same transaction, before payment.
 update public.orders set subtotal=(fiscal->>'canonicalSubtotalMinor')::numeric/100,
 discount_amount=(fiscal->>'canonicalDiscountMinor')::numeric/100,tax_total=(fiscal->>'vatMinor')::numeric/100,
 total_amount=due/100,grand_total=due/100,metadata=metadata||jsonb_build_object('rw_fiscal_snapshot',fiscal)
 where id=result.order_id and tenant_id=p_tenant and branch_id=p_branch and status='queued';
 if not found then raise exception 'RW_FISCAL_SNAPSHOT_WRITE_FAILED';end if;
 select * into strict o from public.orders where id=result.order_id and tenant_id=p_tenant and branch_id=p_branch;
 if o.shift_id<>p_shift or o.subtotal*100<>(fiscal->>'canonicalSubtotalMinor')::numeric or o.grand_total*100<>due
 or o.tax_total*100<>(fiscal->>'vatMinor')::numeric or o.discount_amount*100<>(fiscal->>'canonicalDiscountMinor')::numeric
 or o.total_amount*100<>due or o.gp_amount<>0 or o.metadata->'rw_fiscal_snapshot' is distinct from fiscal or o.status<>'queued'
 or (select coalesce(sum(line_total),0)*100 from public.order_items where tenant_id=p_tenant and branch_id=p_branch and order_id=o.id)<>total
 or (select count(*) from public.order_items where tenant_id=p_tenant and branch_id=p_branch and order_id=o.id)<>jsonb_array_length(p_lines)
 or (select count(*) from public.stock_movements where tenant_id=p_tenant and branch_id=p_branch and ref_table='orders' and ref_id=o.id and movement_type='sale_deduction')<>jsonb_array_length(p_lines)
 or exists(select 1 from jsonb_array_elements(prepared) x where not exists(select 1 from public.ingredients i where i.id=(x->>'ingredient_id')::uuid and i.tenant_id=p_tenant and i.branch_id=p_branch and i.quantity_on_hand=(x->>'stock_before')::numeric-(x->>'base')::numeric))
 or exists(select 1 from public.rw_canonical_test_quote_lines l where l.tenant_id=p_tenant and l.branch_id=p_branch and l.request_key=k
 and (select count(*) from public.stock_movements m where m.tenant_id=p_tenant and m.branch_id=p_branch and m.ref_table='orders' and m.ref_id=o.id and m.ingredient_id=l.ingredient_id and m.movement_type='sale_deduction' and m.quantity_delta=-l.base_quantity)<>1)
 then raise exception 'RW_CANONICAL_RECONCILIATION_FAILED';end if;
 return jsonb_build_object('order_id',o.id,'total_minor',due,'duplicate',false);
end $create$;

-- Synthetic verified transfer evidence, created by fixture owner only.
-- Never accept QR display or browser-supplied verification as funds received.
create table public.rw_canonical_test_transfer_evidence (
 id uuid primary key,tenant_id uuid not null references public.tenants(id),branch_id uuid not null references public.branches(id),
 request_id uuid not null,amount_minor bigint not null check(amount_minor between 1 and 999999999999),
 provider_reference text not null unique check(length(btrim(provider_reference)) between 1 and 150),
 verification_status text not null check(verification_status in ('verified','failed')),
 expires_at timestamptz not null
);
create table public.rw_canonical_test_transfer_uses (
 evidence_id uuid primary key references public.rw_canonical_test_transfer_evidence(id),
 tenant_id uuid not null,branch_id uuid not null,request_key text not null,order_id uuid not null,
 unique(tenant_id,branch_id,request_key),unique(tenant_id,branch_id,order_id)
);
alter table public.rw_canonical_test_transfer_evidence enable row level security;
alter table public.rw_canonical_test_transfer_uses enable row level security;
revoke all on public.rw_canonical_test_transfer_evidence,public.rw_canonical_test_transfer_uses from public,anon,authenticated,service_role;
grant select on public.rw_canonical_test_transfer_evidence to service_role;
grant select,insert on public.rw_canonical_test_transfer_uses to service_role;

create function public.rw_canonical_tender_test(p_tenant uuid,p_branch uuid,p_actor uuid,p_order uuid,p_id uuid,p_expected_minor bigint,p_tender jsonb)
returns jsonb language plpgsql security invoker set search_path=pg_catalog,public as $pay$
declare k text:='rw-payment:'||p_id::text; o public.orders%rowtype; q public.rw_canonical_test_quotes%rowtype;
 prior public.rw_canonical_test_payment_links%rowtype; evidence public.rw_canonical_test_transfer_evidence%rowtype;
 cash_minor numeric; bank_minor numeric; received numeric; change_minor numeric; evidence_id uuid; lines jsonb:='[]'; payload jsonb; result record; replay boolean;
begin
 if current_database()<>'rw_warehouse_test' then raise exception 'DISPOSABLE_DATABASE_REQUIRED';end if;
 perform public.rw_require_procurement_actor_candidate(p_tenant,p_branch,p_actor,false);
 if p_id is null or p_order is null or p_expected_minor is null or p_expected_minor not between 1 and 999999999999
 or jsonb_typeof(p_tender) is distinct from 'object' or not(p_tender ?& array['cash_minor','transfer_minor','cash_received_minor','evidence_id'])
 or p_tender-array['cash_minor','transfer_minor','cash_received_minor','evidence_id']<>'{}'::jsonb
 or jsonb_typeof(p_tender->'cash_minor') is distinct from 'number' or jsonb_typeof(p_tender->'transfer_minor') is distinct from 'number'
 or jsonb_typeof(p_tender->'cash_received_minor') is distinct from 'number' then raise exception 'RW_INVALID_TENDER';end if;
 cash_minor:=(p_tender->>'cash_minor')::numeric;bank_minor:=(p_tender->>'transfer_minor')::numeric;received:=(p_tender->>'cash_received_minor')::numeric;
 if cash_minor<>trunc(cash_minor) or bank_minor<>trunc(bank_minor) or received<>trunc(received)
 or cash_minor not between 0 and 999999999999 or bank_minor not between 0 and 999999999999 or received not between 0 and 999999999999
 or (cash_minor=0 and received<>0) then raise exception 'RW_INVALID_TENDER';end if;
 if cash_minor+bank_minor<>p_expected_minor then raise exception 'RW_PAYMENT_TOTAL_MISMATCH';end if;
 if received<cash_minor then raise exception 'RW_CASH_INSUFFICIENT';end if;
 change_minor:=received-cash_minor;
 if bank_minor>0 then
  if jsonb_typeof(p_tender->'evidence_id') is distinct from 'string' or (p_tender->>'evidence_id') !~* '^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$' then raise exception 'RW_TRANSFER_EVIDENCE_REQUIRED';end if;
  evidence_id:=(p_tender->>'evidence_id')::uuid;
 elsif p_tender->'evidence_id' is distinct from 'null'::jsonb then raise exception 'RW_INVALID_TENDER';end if;
 perform pg_advisory_xact_lock(hashtextextended('rw-canonical-pay:'||p_tenant::text||':'||p_branch::text||':'||p_order::text,0));
 select * into o from public.orders where tenant_id=p_tenant and branch_id=p_branch and id=p_order;
 if not found then raise exception 'ORDER_NOT_FOUND';end if;
 select * into q from public.rw_canonical_test_quotes where tenant_id=p_tenant and branch_id=p_branch and request_key=o.request_id;
 if not found or q.total_minor<>p_expected_minor or o.grand_total*100<>q.total_minor or o.tax_total*100<>(q.fiscal_snapshot->>'vatMinor')::numeric or o.subtotal*100<>(q.fiscal_snapshot->>'canonicalSubtotalMinor')::numeric or o.discount_amount*100<>(q.fiscal_snapshot->>'canonicalDiscountMinor')::numeric or o.gp_amount<>0 or o.total_amount*100<>q.total_minor or o.metadata->'rw_fiscal_snapshot' is distinct from q.fiscal_snapshot then raise exception 'RW_PAYMENT_TOTAL_MISMATCH';end if;
 if (bank_minor>0 and q.request_key is distinct from 'rw-test:'||p_id::text) or q.actor<>p_actor then raise exception 'REQUEST_CONFLICT';end if;
 select * into prior from public.rw_canonical_test_payment_links where tenant_id=p_tenant and branch_id=p_branch and order_id=p_order;
 replay:=found;
 if replay and (prior.request_key<>k or prior.actor<>p_actor or prior.payload->'tender' is distinct from p_tender) then raise exception 'REQUEST_CONFLICT';end if;
 if cash_minor>0 then lines:=lines||jsonb_build_array(jsonb_build_object('method','cash','amount',cash_minor/100));end if;
 if bank_minor>0 then
  select * into evidence from public.rw_canonical_test_transfer_evidence e where e.id=evidence_id and e.tenant_id=p_tenant and e.branch_id=p_branch and e.request_id=p_id and e.amount_minor=bank_minor and e.verification_status='verified';
  if not found or (not replay and evidence.expires_at<=now()) then raise exception 'RW_TRANSFER_EVIDENCE_INVALID';end if;
  lines:=lines||jsonb_build_array(jsonb_build_object('method','bank_transfer','amount',bank_minor/100,'reference_no',evidence.provider_reference));
  if replay then
   if not exists(select 1 from public.rw_canonical_test_transfer_uses u where u.evidence_id=evidence.id and u.tenant_id=p_tenant and u.branch_id=p_branch and u.request_key=k and u.order_id=p_order) then raise exception 'RW_TRANSFER_RECONCILIATION_FAILED';end if;
  else
   insert into public.rw_canonical_test_transfer_uses values(evidence.id,p_tenant,p_branch,k,p_order) on conflict do nothing;
   if not found then raise exception 'RW_TRANSFER_ALREADY_USED';end if;
  end if;
 end if;
 payload:=jsonb_build_object('tender',p_tender,'lines',lines,'cashReceivedMinor',received,'changeMinor',change_minor);
 if replay then
  if prior.payload is distinct from payload then raise exception 'REQUEST_CONFLICT';end if;
  if not public.rw_assert_fiscal_payment_test(p_tenant,p_branch,p_order,p_actor,lines,k) then raise exception 'RW_FISCAL_INVARIANT_FAILED';end if;
 else
  perform 1 from public.shifts where id=o.shift_id and tenant_id=p_tenant and branch_id=p_branch and status='open' for share;
  if not found then raise exception 'SHIFT_NOT_OPEN';end if;
  if o.status<>'queued' or exists(select 1 from public.payments where tenant_id=p_tenant and branch_id=p_branch and order_id=p_order) then raise exception 'RW_UNLINKED_PAYMENT';end if;
  insert into public.rw_canonical_test_payment_links values(p_tenant,p_branch,k,p_order,p_actor,payload);
  select * into strict result from public.complete_pos_payment_tx(p_tenant,p_branch,p_order,p_actor,lines,k);
  if result.duplicate_request or result.total_paid*100<>q.total_minor or result.order_status<>'completed' then raise exception 'RW_PAYMENT_RECONCILIATION_FAILED';end if;
  update public.orders set metadata=metadata||jsonb_build_object('rw_tender_snapshot',payload) where tenant_id=p_tenant and branch_id=p_branch and id=p_order and status='completed';
  if not found then raise exception 'RW_PAYMENT_RECONCILIATION_FAILED';end if;
 end if;
 select * into strict o from public.orders where tenant_id=p_tenant and branch_id=p_branch and id=p_order;
 if o.status<>'completed' or o.paid_total*100<>q.total_minor or o.metadata->'rw_tender_snapshot' is distinct from payload
 or (select count(*) from public.payments where tenant_id=p_tenant and branch_id=p_branch and order_id=p_order)<>jsonb_array_length(lines)
 or exists(select 1 from jsonb_array_elements(lines) x where (select count(*) from public.payments p where p.tenant_id=p_tenant and p.branch_id=p_branch and p.order_id=p_order and p.request_group_id=k and p.status='paid' and p.method::text=x->>'method' and p.amount=(x->>'amount')::numeric and p.reference_no is not distinct from x->>'reference_no')<>1)
 then raise exception 'RW_PAYMENT_RECONCILIATION_FAILED';end if;
 return jsonb_build_object('order_id',p_order,'paid_minor',q.total_minor,'cash_received_minor',received,'change_minor',change_minor,'duplicate',replay);
end $pay$;

-- Compatibility wrapper for the prior cash-only fixture assertions.
create function public.rw_canonical_pay_test(p_tenant uuid,p_branch uuid,p_actor uuid,p_order uuid,p_id uuid,p_method text,p_expected_minor bigint)
returns jsonb language plpgsql security invoker set search_path=pg_catalog,public as $cashpay$
begin
 if p_method is distinct from 'cash' then raise exception 'RW_PAYMENT_NOT_SUPPORTED';end if;
 return public.rw_canonical_tender_test(p_tenant,p_branch,p_actor,p_order,p_id,p_expected_minor,
 jsonb_build_object('cash_minor',p_expected_minor,'transfer_minor',0,'cash_received_minor',p_expected_minor,'evidence_id',null));
end $cashpay$;
revoke all on function public.rw_canonical_create_test(uuid,uuid,uuid,uuid,uuid,jsonb,bigint,text,jsonb),public.rw_canonical_pay_test(uuid,uuid,uuid,uuid,uuid,text,bigint),public.rw_canonical_tender_test(uuid,uuid,uuid,uuid,uuid,bigint,jsonb) from public,anon,authenticated;
grant execute on function public.rw_canonical_create_test(uuid,uuid,uuid,uuid,uuid,jsonb,bigint,text,jsonb),public.rw_canonical_pay_test(uuid,uuid,uuid,uuid,uuid,text,bigint),public.rw_canonical_tender_test(uuid,uuid,uuid,uuid,uuid,bigint,jsonb) to service_role;

-- Cash-only end-to-end rehearsal. Canonical create and payment must be in one
-- transaction. Never install this function in a customer database.
create function public.rw_canonical_cash_checkout_test(p_tenant uuid,p_branch uuid,p_actor uuid,p_shift uuid,p_id uuid,p_lines jsonb,p_quote_minor bigint,p_tender_minor bigint,p_price_mode text default 'wholesale',p_fiscal_request jsonb default null)
returns jsonb language plpgsql security invoker set search_path=pg_catalog,public as $cash$
declare created jsonb; paid jsonb; oid uuid; snapshot_cost numeric;
begin
 if current_database()<>'rw_warehouse_test' then raise exception 'DISPOSABLE_DATABASE_REQUIRED';end if;
 perform public.rw_require_procurement_actor_candidate(p_tenant,p_branch,p_actor,false);
 if p_id is null or p_tender_minor is null or p_tender_minor<=0 then raise exception 'RW_INVALID_TENDER';end if;
 -- Both helpers serialize the same request/order. An exception from the
 -- payment step rolls back the created order, quote and stock movements.
 created:=public.rw_canonical_create_test(p_tenant,p_branch,p_actor,p_shift,p_id,p_lines,p_quote_minor,p_price_mode,p_fiscal_request);
 oid:=(created->>'order_id')::uuid;
 paid:=public.rw_canonical_pay_test(p_tenant,p_branch,p_actor,oid,p_id,'cash',p_tender_minor);
 if (created->>'duplicate')::boolean is distinct from (paid->>'duplicate')::boolean
 then raise exception 'RW_CHECKOUT_INCOMPLETE_REPLAY';end if;
 select coalesce(sum(cogs_minor),0) into snapshot_cost from public.rw_canonical_test_quote_lines
 where tenant_id=p_tenant and branch_id=p_branch and request_key='rw-test:'||p_id::text;
 return jsonb_build_object('order_id',oid,'total_minor',public.rw_finance_exact_minor_candidate(created->'total_minor'),
 'paid_minor',(paid->>'paid_minor')::bigint,'cogs_snapshot_minor',snapshot_cost,'duplicate',(created->>'duplicate')::boolean,
 'gl_posted',false,'vat_verified',false,'synthetic',true);
end $cash$;
revoke all on function public.rw_canonical_cash_checkout_test(uuid,uuid,uuid,uuid,uuid,jsonb,bigint,bigint,text,jsonb) from public,anon,authenticated;
grant execute on function public.rw_canonical_cash_checkout_test(uuid,uuid,uuid,uuid,uuid,jsonb,bigint,bigint,text,jsonb) to service_role;
-- All tenders use the same transaction boundary as cash, with no direct fallback.
create function public.rw_canonical_tender_checkout_test(p_tenant uuid,p_branch uuid,p_actor uuid,p_shift uuid,p_id uuid,p_lines jsonb,p_quote_minor bigint,p_tender jsonb,p_price_mode text default 'wholesale',p_fiscal_request jsonb default null)
returns jsonb language plpgsql security invoker set search_path=pg_catalog,public as $checkout$
declare created jsonb; paid jsonb;
begin
 if current_database()<>'rw_warehouse_test' then raise exception 'DISPOSABLE_DATABASE_REQUIRED';end if;
 created:=public.rw_canonical_create_test(p_tenant,p_branch,p_actor,p_shift,p_id,p_lines,p_quote_minor,p_price_mode,p_fiscal_request);
 paid:=public.rw_canonical_tender_test(p_tenant,p_branch,p_actor,(created->>'order_id')::uuid,p_id,p_quote_minor,p_tender);
 if (created->>'duplicate')::boolean is distinct from (paid->>'duplicate')::boolean then raise exception 'RW_CHECKOUT_INCOMPLETE_REPLAY';end if;
 return paid||jsonb_build_object('total_minor',created->'total_minor','synthetic',true,'gl_posted',false);
end $checkout$;
revoke all on function public.rw_canonical_tender_checkout_test(uuid,uuid,uuid,uuid,uuid,jsonb,bigint,jsonb,text,jsonb) from public,anon,authenticated;
grant execute on function public.rw_canonical_tender_checkout_test(uuid,uuid,uuid,uuid,uuid,jsonb,bigint,jsonb,text,jsonb) to service_role;
commit;
