-- Disposable UAT: isolated reservation and fulfillment ledger.
-- NOT integrated with live POS inventory writers; never install in production.
do $$begin if current_database()<>'rw_warehouse_test' or inet_server_addr() is null then raise exception 'DISPOSABLE_DATABASE_REQUIRED';end if;end$$;
create table public.rw_order_reservation_candidate(
 tenant_id uuid not null,branch_id uuid not null,quotation_id uuid not null,ingredient_id uuid not null references public.ingredients(id),
 quantity numeric not null check(quantity>0 and quantity=trunc(quantity)),created_at timestamptz not null default clock_timestamp(),
 primary key(tenant_id,branch_id,quotation_id,ingredient_id),
 foreign key(tenant_id,branch_id,quotation_id) references public.rw_sales_order_candidate on delete restrict);
-- Frozen cost and revenue snapshots for fulfillment; never recalculate from current catalog.
create table public.rw_fulfillment_cost_candidate(
 tenant_id uuid not null,branch_id uuid not null,quotation_id uuid not null,product_id uuid not null,ingredient_id uuid not null,
 sku text not null,quantity bigint not null check(quantity>0),gross_minor bigint not null,discount_minor bigint not null,net_minor bigint not null,cogs_minor bigint not null check(cogs_minor>=0),
 stock_before numeric not null,avg_cost numeric not null check(avg_cost>=0),created_at timestamptz not null default clock_timestamp(),
 primary key(tenant_id,branch_id,quotation_id,product_id),
 foreign key(tenant_id,branch_id,quotation_id,ingredient_id) references public.rw_order_reservation_candidate on delete restrict,
 check(gross_minor=discount_minor+net_minor and net_minor>0 and discount_minor>=0));
alter table public.rw_fulfillment_cost_candidate enable row level security;
revoke all on public.rw_fulfillment_cost_candidate from public,anon,authenticated,service_role;
grant select,insert on public.rw_fulfillment_cost_candidate to service_role;
create table public.rw_order_lifecycle_event_candidate(
 tenant_id uuid not null,branch_id uuid not null,quotation_id uuid not null,action text not null check(action in ('reserve','release','fulfill')),
 actor_id uuid not null,evidence text not null check(length(evidence) between 3 and 300),created_at timestamptz not null default clock_timestamp(),
 primary key(tenant_id,branch_id,quotation_id,action),
 foreign key(tenant_id,branch_id,quotation_id) references public.rw_sales_order_candidate on delete restrict);
alter table public.rw_order_reservation_candidate enable row level security;
alter table public.rw_order_lifecycle_event_candidate enable row level security;
revoke all on public.rw_order_reservation_candidate,public.rw_order_lifecycle_event_candidate from public,anon,authenticated,service_role;
grant select,insert on public.rw_order_reservation_candidate,public.rw_order_lifecycle_event_candidate to service_role;
create function public.rw_order_lifecycle_state_candidate(t uuid,b uuid,a uuid,p_id uuid)
returns jsonb language plpgsql security invoker set search_path=pg_catalog,public as $state$
declare state text;events jsonb;
begin
 perform public.rw_promotion_scope_candidate(t,b,a,true);
 if current_database()<>'rw_warehouse_test' then raise exception 'DISPOSABLE_DATABASE_REQUIRED';end if;
 if not exists(select 1 from public.rw_sales_order_candidate where tenant_id=t and branch_id=b and quotation_id=p_id) then raise exception 'RW_ORDER_NOT_FOUND';end if;
 select coalesce(jsonb_agg(jsonb_build_object('action',action,'at',created_at,'evidence',evidence) order by created_at,action),'[]') into events from public.rw_order_lifecycle_event_candidate where tenant_id=t and branch_id=b and quotation_id=p_id;
 state:=case when events @> '[{"action":"fulfill"}]' then 'fulfilled' when events @> '[{"action":"release"}]' then 'released' when events @> '[{"action":"reserve"}]' then 'reserved' else 'pending_fulfillment' end;
 return jsonb_build_object('quotationId',p_id,'status',state,'stockReserved',state='reserved','paymentRecorded',false,'checkoutEnabled',false,'events',events);
end $state$;
create function public.rw_order_lifecycle_candidate(t uuid,b uuid,a uuid,p_id uuid,p_action text,p_evidence text)
returns jsonb language plpgsql security invoker set search_path=pg_catalog,public set lock_timeout='3s' as $life$
declare so public.rw_sales_order_candidate%rowtype;e public.rw_order_lifecycle_event_candidate%rowtype;state text;ln jsonb;pid uuid;iid uuid;qty numeric;held numeric;available numeric;r record;stock public.ingredients%rowtype;fiscal_line jsonb;product_line jsonb;cost numeric;
begin
 perform public.rw_promotion_scope_candidate(t,b,a,true);
 if current_database()<>'rw_warehouse_test' or p_action is null or p_action not in ('reserve','release','fulfill') or p_evidence is null or length(btrim(p_evidence)) not between 3 and 300 then raise exception 'RW_ORDER_ACTION_INVALID';end if;
 -- Serialize reservation actions in a branch; lock physical inventory in UUID order.
 perform pg_advisory_xact_lock(hashtextextended('rw_order_reservation:'||t::text||':'||b::text,0));
 select * into so from public.rw_sales_order_candidate where tenant_id=t and branch_id=b and quotation_id=p_id;
 if not found then raise exception 'RW_ORDER_NOT_FOUND';end if;
 select * into e from public.rw_order_lifecycle_event_candidate where tenant_id=t and branch_id=b and quotation_id=p_id and action=p_action;
 if found then
  if e.evidence<>btrim(p_evidence) then raise exception 'RW_ORDER_ACTION_CONFLICT';end if;
  return public.rw_order_lifecycle_state_candidate(t,b,a,p_id)||'{"duplicate":true}'::jsonb;
 end if;
 state:=public.rw_order_lifecycle_state_candidate(t,b,a,p_id)->>'status';
 if p_action='reserve' then
  if state<>'pending_fulfillment' then raise exception 'RW_ORDER_STATE_CONFLICT';end if;
  for ln in select value from jsonb_array_elements(so.snapshot->'quotation'->'lines') order by value->>'productId' loop
   pid:=(ln->>'productId')::uuid;qty:=(ln->'pricing'->>'baseQuantity')::numeric;
   perform 1 from public.products where id=pid and tenant_id=t and branch_id=b and is_active and deleted_at is null and stock_deduction_mode='recipe_deduction' and updated_at=(ln->>'revision')::timestamptz for share;
   if not found or (select count(*) from public.recipes where product_id=pid)<>1 then raise exception 'RW_ORDER_MAPPING_CONFLICT';end if;
   select rp.ingredient_id into iid from public.recipes rp join public.ingredients i on i.id=rp.ingredient_id where rp.product_id=pid and rp.tenant_id=t and rp.branch_id=b and i.tenant_id=t and i.branch_id=b and i.base_unit='piece' and i.name like 'STOCK:%' and rp.quantity_per_item=1 and not rp.applies_when_takeaway_only and (select count(*) from public.recipes where ingredient_id=i.id)=1;
   if not found or qty is null or qty<=0 or qty<>trunc(qty) then raise exception 'RW_ORDER_MAPPING_CONFLICT';end if;
   insert into public.rw_order_reservation_candidate values(t,b,p_id,iid,qty,clock_timestamp());
  end loop;
  for r in select ingredient_id,quantity from public.rw_order_reservation_candidate where tenant_id=t and branch_id=b and quotation_id=p_id order by ingredient_id loop
   select quantity_on_hand into available from public.ingredients where id=r.ingredient_id and tenant_id=t and branch_id=b for update;
   if not found then raise exception 'RW_ORDER_MAPPING_CONFLICT';end if;
   select coalesce(sum(rs.quantity),0) into held from public.rw_order_reservation_candidate rs where rs.tenant_id=t and rs.branch_id=b and rs.ingredient_id=r.ingredient_id and rs.quotation_id<>p_id and not exists(select 1 from public.rw_order_lifecycle_event_candidate ev where ev.tenant_id=t and ev.branch_id=b and ev.quotation_id=rs.quotation_id and ev.action in ('release','fulfill'));
   if available-held<r.quantity then raise exception 'RW_ORDER_STOCK_INSUFFICIENT';end if;
  end loop;
 elsif state<>'reserved' then raise exception 'RW_ORDER_STATE_CONFLICT';
 elsif p_action='fulfill' then
  -- In this fixture only: physical inventory update and immutable fulfillment event are atomic.
  for r in select ingredient_id,quantity from public.rw_order_reservation_candidate where tenant_id=t and branch_id=b and quotation_id=p_id order by ingredient_id loop
   select * into stock from public.ingredients where id=r.ingredient_id and tenant_id=t and branch_id=b for update;
   if not found or stock.quantity_on_hand<r.quantity or stock.quantity_on_hand<>trunc(stock.quantity_on_hand) or stock.avg_unit_cost is null or stock.avg_unit_cost<0 then raise exception 'RW_ORDER_COST_UNAVAILABLE';end if;
   select v into strict product_line from jsonb_array_elements(so.snapshot->'quotation'->'lines') v join public.recipes rp on rp.product_id=(v->>'productId')::uuid and rp.ingredient_id=r.ingredient_id and rp.tenant_id=t and rp.branch_id=b and rp.quantity_per_item=1 and not rp.applies_when_takeaway_only;
   select v into strict fiscal_line from jsonb_array_elements(so.snapshot->'quotation'->'fiscal'->'lines') v where v->>'id'=product_line->>'productId';
   if (product_line->'pricing'->>'baseQuantity')::numeric is distinct from r.quantity then raise exception 'RW_ORDER_COST_UNAVAILABLE';end if;
   cost:=round(r.quantity*stock.avg_unit_cost*100);
   if cost not between 0 and 999999999999 then raise exception 'RW_ORDER_COST_UNAVAILABLE';end if;
   insert into public.rw_fulfillment_cost_candidate(tenant_id,branch_id,quotation_id,product_id,ingredient_id,sku,quantity,gross_minor,discount_minor,net_minor,cogs_minor,stock_before,avg_cost)
   values(t,b,p_id,(product_line->>'productId')::uuid,r.ingredient_id,product_line->>'sku',r.quantity,(fiscal_line->>'grossMinor')::bigint,(fiscal_line->>'lineDiscountMinor')::bigint+(fiscal_line->>'billDiscountMinor')::bigint,(fiscal_line->>'netBeforeTaxMinor')::bigint,cost,stock.quantity_on_hand,stock.avg_unit_cost);
   update public.ingredients set quantity_on_hand=quantity_on_hand-r.quantity where id=r.ingredient_id and tenant_id=t and branch_id=b and quantity_on_hand>=r.quantity;
   if not found then raise exception 'RW_ORDER_STOCK_INSUFFICIENT';end if;
  end loop;
 end if;
 insert into public.rw_order_lifecycle_event_candidate(tenant_id,branch_id,quotation_id,action,actor_id,evidence) values(t,b,p_id,p_action,a,btrim(p_evidence));
 return public.rw_order_lifecycle_state_candidate(t,b,a,p_id)||'{"duplicate":false}'::jsonb;
end $life$;
revoke all on function public.rw_order_lifecycle_state_candidate(uuid,uuid,uuid,uuid),public.rw_order_lifecycle_candidate(uuid,uuid,uuid,uuid,text,text) from public,anon,authenticated,service_role;
grant execute on function public.rw_order_lifecycle_state_candidate(uuid,uuid,uuid,uuid),public.rw_order_lifecycle_candidate(uuid,uuid,uuid,uuid,text,text) to service_role;
