-- Disposable-only scoped extension of captured canonical payment invariant.
-- Original fixture remains intact; never apply this file to production.
begin;
do $$ begin if current_database()<>'rw_warehouse_test' then raise exception 'DISPOSABLE_DATABASE_REQUIRED';end if;end $$;
create function public.rw_assert_fiscal_payment_test(p_tenant uuid,p_branch uuid,p_order uuid,p_actor uuid,p_lines jsonb,p_group text)
returns boolean language plpgsql security invoker set search_path=pg_catalog,public as $assert$
declare o public.orders%rowtype; q public.rw_canonical_test_quotes%rowtype; s jsonb; vm text; rate numeric;
 gross numeric; cuts numeric; net numeric; vat numeric; due numeric; cs numeric; cd numeric; n integer;
begin
 if current_database()<>'rw_warehouse_test' then raise exception 'DISPOSABLE_DATABASE_REQUIRED';end if;
 select * into strict o from public.orders where id=p_order and tenant_id=p_tenant and branch_id=p_branch;
 select * into q from public.rw_canonical_test_quotes where tenant_id=p_tenant and branch_id=p_branch and request_key=o.request_id;
 if not found then
  if coalesce(o.request_id,'') like 'rw-test:%' or o.metadata ? 'rw_fiscal_snapshot' then raise exception 'RW_FISCAL_QUOTE_REQUIRED';end if;
  return false;
 end if;
 s:=q.fiscal_snapshot; vm:=s->'vat'->>'mode'; rate:=(s->'vat'->>'rateBps')::numeric;
 gross:=(s->>'subtotalMinor')::numeric;cuts:=(s->>'discountMinor')::numeric;net:=(s->>'netBeforeTaxMinor')::numeric;
 vat:=(s->>'vatMinor')::numeric;due:=(s->>'grandTotalMinor')::numeric;
 cs:=(s->>'canonicalSubtotalMinor')::numeric;cd:=(s->>'canonicalDiscountMinor')::numeric;n:=jsonb_array_length(q.payload);
 if q.actor<>p_actor or o.shift_id<>q.shift_id or o.created_by<>q.actor or o.order_type<>'takeaway' or o.channel is distinct from 'pos'
 or o.metadata->'rw_fiscal_snapshot' is distinct from s
 or not exists(select 1 from public.rw_canonical_test_payment_links l where l.tenant_id=p_tenant and l.branch_id=p_branch and l.order_id=p_order and l.actor=p_actor and l.request_key=p_group and l.payload->'lines'=p_lines)
 then raise exception 'RW_FISCAL_PAYMENT_LINK_REQUIRED';end if;
 if vm not in ('disabled','exclusive','inclusive') or rate not between 0 and 10000 or ((vm='disabled') is distinct from (rate=0))
 or gross<=0 or cuts<0 or cuts>gross or due<=0 or net<0 or vat<0
 or cuts is distinct from (s->>'lineDiscountMinor')::numeric+(s->>'billDiscountMinor')::numeric
 or gross-cuts is distinct from (s->>'discountedMinor')::numeric
 or vat is distinct from (case vm when 'exclusive' then round((gross-cuts)*rate/10000) when 'inclusive' then round((gross-cuts)*rate/(10000+rate)) else 0 end)
 or net is distinct from (case when vm='inclusive' then gross-cuts-vat else gross-cuts end)
 or due is distinct from net+vat or due is distinct from q.total_minor::numeric
 or (s->>'taxableBaseMinor')::numeric is distinct from (case when vm='disabled' then 0 else net end)
 or cs is distinct from (case when vm='inclusive' then gross-round(gross*rate/(10000+rate)) else gross end)
 or cd is distinct from cs-net or cd<0
 or o.subtotal*100 is distinct from cs or o.discount_amount*100 is distinct from cd or o.tax_total*100 is distinct from vat
 or o.gp_amount<>0 or o.total_amount*100 is distinct from due or o.grand_total*100 is distinct from due
 or (select coalesce(sum((x->>'amount')::numeric*100),0) from jsonb_array_elements(p_lines) x) is distinct from due
 then raise exception 'RW_FISCAL_INVARIANT_FAILED';end if;
 -- Exact line-level checks retain the catalog price and quantity, not a rounded
 -- tax-exclusive unit price. Aggregate gross is matched to the fiscal snapshot;
 -- canonical subtotal is independently derived from that same gross.
 if (select count(*) from public.rw_canonical_test_quote_lines l where l.tenant_id=p_tenant and l.branch_id=p_branch and l.request_key=q.request_key)<>n
 or (select count(*) from public.order_items i where i.tenant_id=p_tenant and i.branch_id=p_branch and i.order_id=p_order)<>n
 or (select count(*) from public.stock_movements m where m.tenant_id=p_tenant and m.branch_id=p_branch and m.ref_table='orders' and m.ref_id=p_order and m.movement_type='sale_deduction')<>n
 or jsonb_array_length(s->'lines') is distinct from n
 or (select coalesce(sum(i.line_total)*100,0) from public.order_items i where i.tenant_id=p_tenant and i.branch_id=p_branch and i.order_id=p_order) is distinct from gross
 or exists(select 1 from public.rw_canonical_test_quote_lines l where l.tenant_id=p_tenant and l.branch_id=p_branch and l.request_key=q.request_key and (
   (select count(*) from public.order_items i where i.tenant_id=p_tenant and i.branch_id=p_branch and i.order_id=p_order and i.product_id=l.product_id and i.quantity=l.base_quantity and i.unit_price*100=l.unit_minor and i.line_total*100=l.base_quantity::numeric*l.unit_minor)<>1
   or (select count(*) from public.stock_movements m where m.tenant_id=p_tenant and m.branch_id=p_branch and m.ref_table='orders' and m.ref_id=p_order and m.movement_type='sale_deduction' and m.ingredient_id=l.ingredient_id and m.quantity_delta=-l.base_quantity)<>1
   or (select count(*) from jsonb_array_elements(s->'lines') x where x->>'id'=l.product_id::text and (x->>'grossMinor')::numeric=l.base_quantity::numeric*l.unit_minor)<>1))
 or exists(select 1 from jsonb_array_elements(s->'lines') x where
  (x->>'lineDiscountMinor')::numeric<0 or (x->>'billDiscountMinor')::numeric<0 or (x->>'vatMinor')::numeric<0 or (x->>'netBeforeTaxMinor')::numeric<0
  or (x->>'netBeforeTaxMinor')::numeric is distinct from (x->>'grossMinor')::numeric-(x->>'lineDiscountMinor')::numeric-(x->>'billDiscountMinor')::numeric-(case when vm='inclusive' then (x->>'vatMinor')::numeric else 0 end)
  or (x->>'grandTotalMinor')::numeric is distinct from (x->>'netBeforeTaxMinor')::numeric+(x->>'vatMinor')::numeric)
 or (select sum((x->>'lineDiscountMinor')::numeric) from jsonb_array_elements(s->'lines') x) is distinct from (s->>'lineDiscountMinor')::numeric
 or (select sum((x->>'billDiscountMinor')::numeric) from jsonb_array_elements(s->'lines') x) is distinct from (s->>'billDiscountMinor')::numeric
 or (select sum((x->>'netBeforeTaxMinor')::numeric) from jsonb_array_elements(s->'lines') x) is distinct from net
 or (select sum((x->>'vatMinor')::numeric) from jsonb_array_elements(s->'lines') x) is distinct from vat
 or (select sum((x->>'grandTotalMinor')::numeric) from jsonb_array_elements(s->'lines') x) is distinct from due
 then raise exception 'RW_FISCAL_LINE_INVARIANT_FAILED';end if;
 return true;
end $assert$;
revoke all on function public.rw_assert_fiscal_payment_test(uuid,uuid,uuid,uuid,jsonb,text) from public,anon,authenticated;
grant execute on function public.rw_assert_fiscal_payment_test(uuid,uuid,uuid,uuid,jsonb,text) to service_role;

CREATE OR REPLACE FUNCTION app.complete_pos_payment_tx(p_tenant_id uuid, p_branch_id uuid, p_order_id uuid, p_received_by uuid, p_payment_lines jsonb, p_request_group_id text DEFAULT NULL::text)
 RETURNS TABLE(payment_group_id text, total_paid numeric, order_status text, duplicate_request boolean)
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'pg_catalog', 'public', 'app'
 SET lock_timeout TO '5s'
AS $function$
declare
  v_subtotal numeric(12,2);
  v_total_amount numeric(12,2);
  v_grand_total numeric(12,2);
  v_discount_amount numeric(12,2);
  v_gp_amount numeric(12,2);
  v_tax_total numeric(12,2);
  v_item_subtotal numeric(12,2);
  v_expected_grand_total numeric(12,2);
  v_total_due numeric(12,2);
  v_total_paid numeric(12,2) := 0;
  v_line jsonb;
  v_method public.payment_method;
  v_amount numeric(12,2);
  v_reference text;
  v_order_type text;
  v_channel text;
  v_order_status text;
  v_existing_count integer := 0;
  v_existing_group_id text;
begin
  if p_payment_lines is null
     or jsonb_typeof(p_payment_lines) <> 'array'
     or jsonb_array_length(p_payment_lines) = 0 then
    raise exception 'PAYMENT_LINES_REQUIRED';
  end if;

  select
    round(coalesce(o.subtotal, 0), 2),
    round(coalesce(o.total_amount, 0), 2),
    case when o.grand_total is null then null else round(o.grand_total, 2) end,
    round(coalesce(o.discount_amount, 0), 2),
    round(coalesce(o.gp_amount, 0), 2),
    round(coalesce(o.tax_total, 0), 2),
    o.order_type::text,
    o.channel::text,
    o.status::text
  into
    v_subtotal,
    v_total_amount,
    v_grand_total,
    v_discount_amount,
    v_gp_amount,
    v_tax_total,
    v_order_type,
    v_channel,
    v_order_status
  from public.orders o
  where o.id = p_order_id
    and o.tenant_id = p_tenant_id
    and o.branch_id = p_branch_id
  for update;

  if not found then
    raise exception 'ORDER_NOT_FOUND';
  end if;

  select round(coalesce(sum(oi.line_total) filter (where coalesce(oi.quantity, 0) > 0), 0), 2)
    into v_item_subtotal
  from public.order_items oi
  where oi.tenant_id = p_tenant_id
    and oi.branch_id = p_branch_id
    and oi.order_id = p_order_id;

  -- Only a persisted RW quote + payment link may use the stronger scoped
  -- gross/net invariant. All other orders retain the captured legacy test.
  if not public.rw_assert_fiscal_payment_test(p_tenant_id,p_branch_id,p_order_id,p_received_by,p_payment_lines,p_request_group_id) then
    if abs(v_item_subtotal - v_subtotal) > 0.01 then
      raise exception 'ORDER_FINANCIAL_INVARIANT_VIOLATION:ITEM_SUBTOTAL_MISMATCH';
    end if;
  end if;

  if v_grand_total is not null and abs(v_total_amount - v_grand_total) > 0.01 then
    raise exception 'ORDER_FINANCIAL_INVARIANT_VIOLATION:TOTAL_GRAND_MISMATCH';
  end if;

  v_expected_grand_total := round(v_subtotal - v_discount_amount - v_gp_amount + v_tax_total, 2);
  if v_grand_total is not null and abs(v_grand_total - v_expected_grand_total) > 0.01 then
    raise exception 'ORDER_FINANCIAL_INVARIANT_VIOLATION:GRAND_FORMULA_MISMATCH';
  end if;

  v_total_due := coalesce(v_grand_total, v_total_amount);
  if v_total_due < 0 then
    raise exception 'ORDER_FINANCIAL_INVARIANT_VIOLATION:NEGATIVE_TOTAL_DUE';
  end if;

  -- Global idempotency recovery: a fully-paid order may have stale non-completed
  -- order state after an interrupted/legacy flow. Never try to insert another
  -- payment in that case. Reconcile the order to completed and return replay.
  select
    coalesce(sum(p.amount), 0)::numeric(12,2),
    min(nullif(p.request_group_id, ''))
  into v_total_paid, v_existing_group_id
  from public.payments p
  where p.tenant_id = p_tenant_id
    and p.branch_id = p_branch_id
    and p.order_id = p_order_id;

  if v_total_paid > 0 then
    if abs(v_total_paid - v_total_due) <= 0.01 then
      update public.orders o
      set status = 'completed',
          paid_total = v_total_paid,
          payment_completed_at = coalesce(o.payment_completed_at, now()),
          payment_completed_by = coalesce(o.payment_completed_by, p_received_by)
      where o.id = p_order_id
        and o.tenant_id = p_tenant_id
        and o.branch_id = p_branch_id
        and o.status <> 'cancelled';

      if not found then
        raise exception 'ORDER_CANCELLED_OR_NOT_FOUND';
      end if;

      return query
      select coalesce(v_existing_group_id, p_request_group_id, p_order_id::text), v_total_paid, 'completed'::text, true;
      return;
    end if;

    raise exception 'ORDER_FINANCIAL_INVARIANT_VIOLATION:EXISTING_PAYMENT_TOTAL_MISMATCH';
  end if;

  if p_request_group_id is not null then
    select count(*)
      into v_existing_count
    from public.payments p
    where p.tenant_id = p_tenant_id
      and p.branch_id = p_branch_id
      and p.order_id = p_order_id
      and p.request_group_id = p_request_group_id;

    if v_existing_count > 0 then
      select coalesce(sum(p.amount), 0)::numeric(12,2)
        into v_total_paid
      from public.payments p
      where p.tenant_id = p_tenant_id
        and p.branch_id = p_branch_id
        and p.order_id = p_order_id
        and p.request_group_id = p_request_group_id;

      if abs(v_total_paid - v_total_due) <= 0.01 then
        update public.orders o
        set paid_total = v_total_paid,
            payment_completed_at = coalesce(o.payment_completed_at, now()),
            payment_completed_by = coalesce(o.payment_completed_by, p_received_by)
        where o.id = p_order_id
          and o.tenant_id = p_tenant_id
          and o.branch_id = p_branch_id
          and o.status = 'completed';
      else
        raise exception 'ORDER_FINANCIAL_INVARIANT_VIOLATION:DUPLICATE_PAYMENT_TOTAL_MISMATCH';
      end if;

      return query
      select p_request_group_id, v_total_paid, 'completed'::text, true;
      return;
    end if;
  end if;

  if lower(coalesce(v_order_status, '')) in ('completed', 'paid', 'closed', 'cleared') then
    select
      coalesce(sum(p.amount), 0)::numeric(12,2),
      min(nullif(p.request_group_id, ''))
    into v_total_paid, v_existing_group_id
    from public.payments p
    where p.tenant_id = p_tenant_id
      and p.branch_id = p_branch_id
      and p.order_id = p_order_id;

    if abs(v_total_paid - v_total_due) <= 0.01 and v_total_paid > 0 then
      update public.orders o
      set paid_total = v_total_paid,
          payment_completed_at = coalesce(o.payment_completed_at, now()),
          payment_completed_by = coalesce(o.payment_completed_by, p_received_by)
      where o.id = p_order_id
        and o.tenant_id = p_tenant_id
        and o.branch_id = p_branch_id;

      return query
      select coalesce(v_existing_group_id, p_request_group_id, p_order_id::text), v_total_paid, 'completed'::text, true;
      return;
    end if;

    raise exception 'ORDER_FINANCIAL_INVARIANT_VIOLATION:COMPLETED_PAYMENT_TOTAL_MISMATCH';
  end if;

  if lower(coalesce(v_order_status, '')) = 'cancelled' then
    raise exception 'ORDER_CANCELLED_OR_NOT_FOUND';
  end if;

  v_total_paid := 0;
  for v_line in select value from jsonb_array_elements(p_payment_lines)
  loop
    v_method := (v_line->>'method')::public.payment_method;
    v_amount := round(coalesce((v_line->>'amount')::numeric, 0), 2);
    if v_amount <= 0 then
      raise exception 'INVALID_PAYMENT_AMOUNT';
    end if;
    v_total_paid := v_total_paid + v_amount;
  end loop;

  if abs(v_total_paid - v_total_due) > 0.01 then
    raise exception 'PAYMENT_TOTAL_MISMATCH';
  end if;

  if lower(coalesce(v_channel, '')) = 'table_qr'
     and not exists (
       select 1
       from public.stock_movements sm
       where sm.tenant_id = p_tenant_id
         and sm.branch_id = p_branch_id
         and sm.movement_type = 'sale_deduction'
         and sm.ref_table = 'orders'
         and sm.ref_id = p_order_id
     ) then
    perform *
    from public.deduct_order_recipe_stock(
      p_tenant_id,
      p_branch_id,
      p_order_id,
      v_order_type,
      p_received_by,
      'Auto deduction from Table QR payment',
      'table_qr_payment:' || p_order_id::text
    );
  end if;

  for v_line in select value from jsonb_array_elements(p_payment_lines)
  loop
    v_method := (v_line->>'method')::public.payment_method;
    v_amount := round(coalesce((v_line->>'amount')::numeric, 0), 2);
    v_reference := nullif(v_line->>'reference_no', '');

    insert into public.payments (
      tenant_id,
      branch_id,
      order_id,
      method,
      amount,
      reference_no,
      received_by,
      request_group_id
    ) values (
      p_tenant_id,
      p_branch_id,
      p_order_id,
      v_method,
      v_amount,
      v_reference,
      p_received_by,
      p_request_group_id
    );
  end loop;

  update public.orders o
  set status = 'completed',
      paid_total = v_total_paid,
      payment_completed_at = now(),
      payment_completed_by = p_received_by
  where o.id = p_order_id
    and o.tenant_id = p_tenant_id
    and o.branch_id = p_branch_id
    and o.status <> 'cancelled';

  if not found then
    raise exception 'ORDER_CANCELLED_OR_NOT_FOUND';
  end if;

  return query
  select coalesce(p_request_group_id, ''), v_total_paid, 'completed'::text, false;
end;
$function$;


revoke execute on function app.complete_pos_payment_tx(uuid,uuid,uuid,uuid,jsonb,text) from public,anon,authenticated;
commit;
