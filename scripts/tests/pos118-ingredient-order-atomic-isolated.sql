\set ON_ERROR_STOP on
-- Entire fixture lives in a disposable PostgreSQL service; no merchant DB.
\ir pos118-ingredient-rates-isolated.sql
create schema app;
grant usage on schema app to service_role;
create type public.order_type as enum('dine_in','takeaway','delivery_manual');
create type public.delivery_status as enum('pending');
create type public.stock_movement_type as enum('sale_deduction','sale_void_restore');
alter table public.products add column name text not null default 'Synthetic product';
update public.recipes set quantity_per_item=1 where product_id='44932e7d-5c5e-44d2-a8d2-c610539b042f';
create table public.orders (
 id uuid primary key default gen_random_uuid(),tenant_id uuid not null,branch_id uuid not null,shift_id uuid not null,
 order_no text not null,order_type public.order_type not null,channel text not null,delivery_status public.delivery_status,
 table_id uuid,external_order_code text,customer_name text,notes text,subtotal numeric(12,2) not null,
 discount_amount numeric(12,2) not null default 0,gp_amount numeric(12,2) not null default 0,
 delivery_pricing_channel text,delivery_app_subtotal numeric,delivery_commission_rate_pct numeric,delivery_commission_amount numeric,
 delivery_commission_vat_rate_pct numeric,delivery_commission_vat_amount numeric,delivery_platform_fee_amount numeric,
 delivery_net_payout_amount numeric,delivery_pricing_source_url text,delivery_pricing_note text,
 total_amount numeric(12,2) not null,status text not null,created_by uuid not null,request_id text,
 tax_total numeric(12,2) not null default 0,grand_total numeric(12,2) not null default 0,
 metadata jsonb not null default '{}',created_at timestamptz not null default now(),updated_at timestamptz not null default now(),
 unique(tenant_id,branch_id,request_id),unique(tenant_id,branch_id,order_no)
);
create table public.order_items (
 id uuid primary key default gen_random_uuid(),tenant_id uuid not null,branch_id uuid not null,
 order_id uuid not null references public.orders(id),product_id uuid not null references public.products(id),
 quantity numeric(12,3) not null,unit_price numeric(12,2) not null,line_total numeric(12,2) not null,
 notes text,name text,metadata jsonb not null default '{}'
);
create table public.dining_tables(
 id uuid primary key,tenant_id uuid not null,branch_id uuid not null,is_active boolean not null,status text not null
);
create table public.table_bill_sessions (
 id uuid primary key default gen_random_uuid(),tenant_id uuid not null,branch_id uuid not null,table_id uuid not null,
 order_id uuid, status text not null default 'open',opened_at timestamptz not null default now(),closed_at timestamptz,
 updated_at timestamptz not null default now(),metadata jsonb not null default '{}'
);
create table public.stock_movements(
 id uuid primary key default gen_random_uuid(),tenant_id uuid not null,branch_id uuid not null,ingredient_id uuid not null,
 movement_type public.stock_movement_type not null,quantity_delta numeric not null,reason text not null,
 ref_table text,ref_id uuid,created_by uuid not null,request_id text
);
create table public.branch_inventory_settings(tenant_id uuid,branch_id uuid,allow_negative_stock boolean);
create table public.product_modifier_groups(id uuid,tenant_id uuid,branch_id uuid,product_id uuid,is_active boolean,
 selection_type text,is_required boolean,min_select integer,max_select integer);
create table public.product_modifier_options(id uuid,tenant_id uuid,branch_id uuid,group_id uuid,is_active boolean,price_delta numeric);
create table public.product_modifier_option_ingredients(option_id uuid,tenant_id uuid,branch_id uuid,
 ingredient_id uuid,quantity_delta_per_item numeric);
create table app.suphalak_wholesale_permit_v1(tx_id bigint,request_id text,line_no integer,product_id uuid,quantity numeric,unit_price numeric);
create table public.tenant_pos_notification_settings(tenant_id uuid,branch_id uuid,
 table_qr_kitchen_auto_send_enabled boolean,table_qr_kitchen_auto_send_override text);
-- Capture canonical queue requests transactionally. Not a real KDS/printer.
create table app.synthetic_kitchen_events(order_id uuid,event_key text primary key,action text,item_ids uuid[]);
create function app.enqueue_kitchen_order(p_tenant_id uuid,p_branch_id uuid,p_order_id uuid,p_event_key text,p_action text,p_order_item_ids uuid[])
returns table(kitchen_ticket_id uuid,zone_id uuid,print_job_id uuid,queue_no integer,round_no integer)
language plpgsql as $$
begin
 insert into app.synthetic_kitchen_events values(p_order_id,p_event_key,p_action,p_order_item_ids) on conflict do nothing;
 return query select gen_random_uuid(),gen_random_uuid(),gen_random_uuid(),1,1;
end;
$$;
grant select,insert,update,delete on public.orders,public.order_items,public.table_bill_sessions,public.stock_movements,
 public.dining_tables,public.branch_inventory_settings,public.product_modifier_groups,public.product_modifier_options,
 public.product_modifier_option_ingredients,public.tenant_pos_notification_settings,app.synthetic_kitchen_events,
 app.suphalak_wholesale_permit_v1 to service_role;
-- Exact canonical append and kitchen routing definitions; enqueue is a fixture.
CREATE OR REPLACE FUNCTION app.guard_table_bill_order_item_append()
 RETURNS trigger
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'pg_catalog', 'public', 'app'
 SET lock_timeout TO '5s'
AS $function$
declare
  v_session_status text;
  v_closed_at timestamptz;
begin
  if new.order_id is null then
    return new;
  end if;

  select s.status, s.closed_at
    into v_session_status, v_closed_at
  from public.table_bill_sessions s
  where s.tenant_id = new.tenant_id
    and s.branch_id = new.branch_id
    and s.order_id = new.order_id
  order by
    case when s.status in ('open', 'ordering', 'pending_payment') then 0 else 1 end,
    s.opened_at desc
  limit 1
  for share;

  if found and (v_closed_at is not null or v_session_status not in ('open', 'ordering')) then
    raise exception 'TABLE_SESSION_CLOSED';
  end if;

  return new;
end;
$function$;
CREATE OR REPLACE FUNCTION app.route_inserted_order_items_to_kitchen()
 RETURNS trigger
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'pg_catalog', 'public', 'app', 'extensions'
AS $function$
declare
  v_batch record;
  v_action text;
  v_order_channel text;
  v_store_enabled boolean;
  v_override text;
  v_effective_send boolean;
begin
  for v_batch in
    select
      ni.tenant_id,
      ni.branch_id,
      ni.order_id,
      array_agg(ni.id order by ni.id) as item_ids,
      md5(string_agg(ni.id::text, ',' order by ni.id)) as item_hash
    from new_order_items ni
    group by ni.tenant_id, ni.branch_id, ni.order_id
  loop
    select coalesce(o.channel, '')
      into v_order_channel
    from public.orders o
    where o.id = v_batch.order_id
      and o.tenant_id = v_batch.tenant_id
      and o.branch_id = v_batch.branch_id
    limit 1;

    if v_order_channel = 'table_qr' then
      select
        coalesce(s.table_qr_kitchen_auto_send_enabled, true),
        coalesce(s.table_qr_kitchen_auto_send_override, 'inherit')
      into v_store_enabled, v_override
      from public.tenant_pos_notification_settings s
      where s.tenant_id = v_batch.tenant_id
        and s.branch_id = v_batch.branch_id
      limit 1;

      if not found then
        v_store_enabled := true;
        v_override := 'inherit';
      end if;

      v_effective_send := case v_override
        when 'force_on' then true
        when 'force_off' then false
        else coalesce(v_store_enabled, true)
      end;

      if not v_effective_send then
        continue;
      end if;
    end if;

    if exists (
      select 1
      from public.order_items oi
      where oi.tenant_id = v_batch.tenant_id
        and oi.branch_id = v_batch.branch_id
        and oi.order_id = v_batch.order_id
        and not (oi.id = any(v_batch.item_ids))
    ) then
      v_action := 'add';
    else
      v_action := 'new';
    end if;

    perform *
    from app.enqueue_kitchen_order(
      v_batch.tenant_id,
      v_batch.branch_id,
      v_batch.order_id,
      'order:' || v_batch.order_id::text || ':items:' || v_batch.item_hash,
      v_action,
      v_batch.item_ids
    );
  end loop;
  return null;
end;
$function$;
\ir ../../docs/ops/POS118-INGREDIENT-ORDER-ATOMIC-CANDIDATE.sql
create trigger trg_order_items_enforce_catalog_price before insert or update of order_id,product_id,quantity,unit_price,line_total
  on public.order_items for each row execute function app.enforce_non_delivery_catalog_unit_price();
create trigger trg_order_items_guard_table_bill_append before insert on public.order_items
  for each row execute function app.guard_table_bill_order_item_append();
create trigger trg_order_items_kitchen_route after insert on public.order_items referencing new table as new_order_items
  for each statement execute function app.route_inserted_order_items_to_kitchen();
insert into public.branch_inventory_settings values('81c69db0-930a-4312-9319-80fcf61b4449','98845064-c288-42ad-bf7c-80185e40c90b',false);
insert into public.dining_tables values
 ('00000000-0000-4000-8000-000000000030','81c69db0-930a-4312-9319-80fcf61b4449','98845064-c288-42ad-bf7c-80185e40c90b',true,'available'),
 ('00000000-0000-4000-8000-000000000031','81c69db0-930a-4312-9319-80fcf61b4449','98845064-c288-42ad-bf7c-80185e40c90b',true,'available');
insert into public.table_bill_sessions(tenant_id,branch_id,table_id) values
 ('81c69db0-930a-4312-9319-80fcf61b4449','98845064-c288-42ad-bf7c-80185e40c90b','00000000-0000-4000-8000-000000000030'),
 ('81c69db0-930a-4312-9319-80fcf61b4449','98845064-c288-42ad-bf7c-80185e40c90b','00000000-0000-4000-8000-000000000031');
-- Service-only; unprivileged callers must not create or issue permits.
do $$
begin
 if has_function_privilege('authenticated','public.pos118_commit_portion_dine_in_v1(uuid,uuid,uuid,uuid,uuid,uuid,uuid,integer,text,jsonb,numeric,numeric,numeric,numeric,jsonb,text)','EXECUTE')
  or has_function_privilege('authenticated','public.pos118_recover_portion_dine_in_v1(uuid,uuid,uuid,uuid,uuid,uuid,uuid,integer,text,jsonb,numeric,numeric,numeric)','EXECUTE')
  or has_table_privilege('authenticated','app.pos118_portion_line_permit_v1','INSERT')
 then raise exception 'public permit access'; end if;
end;
$$;
set role service_role;
do $$
declare
 t uuid:='81c69db0-930a-4312-9319-80fcf61b4449'; b uuid:='98845064-c288-42ad-bf7c-80185e40c90b';
 actor uuid:='00000000-0000-4000-8000-000000000003'; owner_id uuid:='00000000-0000-4000-8000-000000000001';
 session_id uuid:='00000000-0000-4000-8000-000000000022'; shift_id uuid:='00000000-0000-4000-8000-000000000021';
 tab uuid:='00000000-0000-4000-8000-000000000030'; tab2 uuid:='00000000-0000-4000-8000-000000000031';
 fo uuid:='44932e7d-5c5e-44d2-a8d2-c610539b042f'; tom uuid:='3e1cb8af-4106-4922-8566-0f2f7637a35e';
 flat uuid:='f17d5446-abdf-4ad2-a64e-c02c4df7acc2'; white uuid:='a9611df7-dd38-45e0-a763-9ee9d1ab328b';
 round_id uuid:='e14a2fee-37ca-465f-82c7-686ec7b362c6';
 l1 uuid:='00000000-0000-4000-8000-000000000041'; l2 uuid:='00000000-0000-4000-8000-000000000042';
 l3 uuid:='00000000-0000-4000-8000-000000000043';
 req1 text:='pos118-portions-00000000-0000-4000-8000-000000000051';
 req2 text:='pos118-portions-00000000-0000-4000-8000-000000000052';
 req3 text:='pos118-portions-00000000-0000-4000-8000-000000000053';
 req4 text:='pos118-portions-00000000-0000-4000-8000-000000000054';
 req5 text:='pos118-portions-00000000-0000-4000-8000-000000000055';
 req6 text:='pos118-portions-00000000-0000-4000-8000-000000000056';
 req7 text:='pos118-portions-00000000-0000-4000-8000-000000000057';
 req8 text:='pos118-portions-00000000-0000-4000-8000-000000000058';
 create_items jsonb; edit_items jsonb; new_line jsonb; retained1 jsonb; retained2 jsonb; retained3 jsonb;
 result jsonb; orderid uuid; flat_original numeric; white_original numeric; round_original numeric;
 nrows bigint; nevents bigint; flat_snapshot jsonb;
begin
 select quantity_on_hand into flat_original from public.ingredients where id=flat;
 select quantity_on_hand into white_original from public.ingredients where id=white;
 select quantity_on_hand into round_original from public.ingredients where id=round_id;
 create_items:=jsonb_build_array(
   jsonb_build_object('lineId',l1,'productId',fo,'quantity',1,'claimedUnitPriceSatang',8000,'priceKind','special',
     'primaryIngredientId',flat,'selections',jsonb_build_array(jsonb_build_object('ingredientId',flat,'portions',2)),'note','ไม่ผัก'),
   jsonb_build_object('lineId',l2,'productId',tom,'quantity',1,'claimedUnitPriceSatang',7000,'priceKind','special',
     'primaryIngredientId',white,'selections',jsonb_build_array(jsonb_build_object('ingredientId',white,'portions',1)),'note',null));
 result:=public.pos118_commit_portion_dine_in_v1(t,b,session_id,actor,shift_id,tab,null,0,req1,create_items,150,0,0,150);
 orderid:=(result->>'orderId')::uuid;
 if (result->>'revision')::integer<>1 or (result->>'totalAmount')::numeric<>150
   or not exists(select 1 from public.table_bill_sessions where table_id=tab and order_id=orderid and status='ordering')
 then raise exception 'create did not attach and total correctly'; end if;
 if (select quantity_on_hand from public.ingredients where id=flat)<>flat_original-2
   or (select quantity_on_hand from public.ingredients where id=white)<>white_original-1
   or (select quantity_on_hand from public.ingredients where id=round_id)<>round_original
   or (select count(*) from public.stock_movements where ref_id=orderid)<>2
 then raise exception 'create selected stock incorrect'; end if;
 if (select count(*) from app.synthetic_kitchen_events where order_id=orderid and action='new')<>1 then raise exception 'kitchen new missing'; end if;
 select metadata->'pos118_portion_snapshot' into flat_snapshot from public.order_items where order_id=orderid and product_id=fo;
 if (flat_snapshot->>'unitPriceSatang')::numeric<>8000 then raise exception 'snapshot incorrect'; end if;
 -- A receipt can be recovered after table status or tax configuration changed,
 -- based on the original identity rather than recalculated tax or stock.
 update public.dining_tables set status='disabled' where id=tab;
 result:=public.pos118_recover_portion_dine_in_v1(t,b,session_id,actor,shift_id,tab,null,0,req1,create_items,150,0,150);
 if (result->>'orderId')::uuid<>orderid or not (result->>'duplicateRequest')::boolean
   or (result->>'totalAmount')::numeric<>150 or result->>'createdAt' is null
   or (result->>'taxTotal')::numeric<>0 or (select count(*) from public.stock_movements where ref_id=orderid)<>2
 then raise exception 'receipt recovery failed'; end if;
 begin
  perform public.pos118_recover_portion_dine_in_v1(t,b,session_id,actor,shift_id,tab,null,0,req1,create_items,150,0,149);
  raise exception 'changed receipt identity accepted';
 exception when raise_exception then if sqlerrm<>'PORTION_REQUEST_CONFLICT' then raise; end if; end;
 update public.dining_tables set status='available' where id=tab;
 if public.pos118_recover_portion_dine_in_v1(t,b,session_id,actor,shift_id,tab2,null,0,req6,create_items,150,0,150) is not null
 then raise exception 'unknown request must not fabricate receipt'; end if;
 -- A replay after the rate changes MUST recover the same bill, not reprice.
 perform public.pos118_set_ingredient_portion_rate_v1(t,b,owner_id,flat,1250,5);
 result:=public.pos118_commit_portion_dine_in_v1(t,b,session_id,actor,shift_id,tab,null,0,req1,create_items,150,0,0,150);
 if (result->>'orderId')::uuid<>orderid or not (result->>'duplicateRequest')::boolean
   or (select count(*) from public.stock_movements where ref_id=orderid)<>2
   or (select count(*) from app.synthetic_kitchen_events where order_id=orderid)<>1 then raise exception 'ambiguous create replay duplicated'; end if;
 begin
  perform public.pos118_commit_portion_dine_in_v1(t,b,session_id,actor,shift_id,tab,null,0,req1,create_items,149,0,0,149);
  raise exception 'mismatched retry accepted';
 exception when raise_exception then if sqlerrm<>'PORTION_REQUEST_CONFLICT' then raise; end if; end;

 retained1:=jsonb_build_object('lineId',l1,'productId',fo,'quantity',1,'claimedUnitPriceSatang',8000,'retain',true);
 retained2:=jsonb_build_object('lineId',l2,'productId',tom,'quantity',1,'claimedUnitPriceSatang',7000,'retain',true);
 new_line:=jsonb_build_object('lineId',l3,'productId',fo,'quantity',1,'claimedUnitPriceSatang',8250,'priceKind','special',
    'primaryIngredientId',flat,'selections',jsonb_build_array(jsonb_build_object('ingredientId',flat,'portions',2)),'note',null);
 edit_items:=jsonb_build_array(retained1,retained2,new_line);
 result:=public.pos118_commit_portion_dine_in_v1(t,b,session_id,actor,shift_id,tab,orderid,1,req2,edit_items,232.5,0,0,232.5);
 if (result->>'revision')::integer<>2 or (result->>'totalAmount')::numeric<>232.5
   or (select quantity_on_hand from public.ingredients where id=flat)<>flat_original-4
   or (select quantity_on_hand from public.ingredients where id=white)<>white_original-1
   or (select metadata->'pos118_portion_snapshot' from public.order_items where order_id=orderid and metadata->'pos118_portion_snapshot'->>'lineId'=l1::text) is distinct from flat_snapshot
 then raise exception 'append repriced old/incorrect new stock'; end if;
 if (select count(*) from app.synthetic_kitchen_events where order_id=orderid and action='add')<>1 then raise exception 'add kitchen event missing'; end if;
 -- An unchanged exact retry cannot cause new stock, kitchen round or revision.
 result:=public.pos118_commit_portion_dine_in_v1(t,b,session_id,actor,shift_id,tab,orderid,1,req2,edit_items,232.5,0,0,232.5);
 if not (result->>'duplicateRequest')::boolean or (select quantity_on_hand from public.ingredients where id=flat)<>flat_original-4
 then raise exception 'edit replay adjusted stock'; end if;
 begin
  perform public.pos118_commit_portion_dine_in_v1(t,b,session_id,actor,shift_id,tab,orderid,1,req3,edit_items,232.5,0,0,232.5);
  raise exception 'stale revision accepted';
 exception when raise_exception then if sqlerrm<>'PORTION_ORDER_REVISION_CONFLICT' then raise; end if; end;
 begin
  perform public.pos118_commit_portion_dine_in_v1(t,b,session_id,actor,shift_id,tab,orderid,2,req3,
    jsonb_build_array(retained1||'{"quantity":2}',retained2,new_line),312.5,0,0,312.5);
  raise exception 'old price used for new bowl';
 exception when raise_exception then if sqlerrm<>'PORTION_RETAINED_LINE_CHANGED' then raise; end if; end;

 retained3:=jsonb_build_object('lineId',l3,'productId',fo,'quantity',1,'claimedUnitPriceSatang',8250,'retain',true);
 result:=public.pos118_commit_portion_dine_in_v1(t,b,session_id,actor,shift_id,tab,orderid,2,req4,
   jsonb_build_array(retained2,retained3),152.5,0,0,152.5);
 if (result->>'revision')::integer<>3 or (select quantity_on_hand from public.ingredients where id=flat)<>flat_original-2
   or (select quantity_on_hand from public.ingredients where id=white)<>white_original-1
   or (select count(*) from app.synthetic_kitchen_events where order_id=orderid and action='cancel')<>1
 then raise exception 'cancel did not restore selected portion only'; end if;
 -- Legacy direct edit and forged snapshot writes cannot bypass permits.
 begin
  perform app.replace_queued_dine_in_order_tx(t,b,shift_id,actor,orderid,tab,'[]',0,0,0,0,0,'[]');
  raise exception 'legacy replace bypass accepted';
 exception when raise_exception then if sqlerrm<>'PORTION_ORDER_REQUIRES_SCOPED_WRITE' then raise; end if; end;
 begin
  update public.order_items set unit_price=0,line_total=0 where order_id=orderid and quantity>0;
  raise exception 'forged update accepted';
 exception when raise_exception then if sqlerrm<>'PORTION_WRITE_FORBIDDEN' then raise; end if; end;
 begin
  update public.order_items set metadata=metadata-'pos118_portion_snapshot' where order_id=orderid and quantity>0;
  raise exception 'snapshot removal accepted';
 exception when raise_exception then if sqlerrm<>'PORTION_SNAPSHOT_IMMUTABLE' then raise; end if; end;
 -- Clear is an authorized new revision; restore everything and do not delete history.
 result:=public.pos118_commit_portion_dine_in_v1(t,b,session_id,actor,shift_id,tab,orderid,3,req5,'[]',0,0,0,0);
 if (result->>'revision')::integer<>4 or (result->>'totalAmount')::numeric<>0
   or (select quantity_on_hand from public.ingredients where id=flat)<>flat_original
   or (select quantity_on_hand from public.ingredients where id=white)<>white_original
   or (select quantity_on_hand from public.ingredients where id=round_id)<>round_original
   or exists(select 1 from public.order_items where order_id=orderid and quantity>0)
   or (select count(*) from app.synthetic_kitchen_events where order_id=orderid and action='cancel')<>2
 then raise exception 'clear incorrect'; end if;

 -- Disabled table must refuse a brand-new mutation, before any stock changes.
 update public.dining_tables set status='disabled' where id=tab2;
 begin
  perform public.pos118_commit_portion_dine_in_v1(t,b,session_id,actor,shift_id,tab2,null,0,req6,
    jsonb_build_array(new_line),82.5,0,0,82.5);
  raise exception 'disabled table accepted';
 exception when raise_exception then if sqlerrm<>'PORTION_TABLE_UNAVAILABLE' then raise; end if; end;
 update public.dining_tables set status='available' where id=tab2;
 -- Failed stock check rolls back order, line, kitchen outbox, permit, and table link.
 update public.ingredients set quantity_on_hand=1 where id=flat;
 select count(*) into nrows from public.orders;
 select count(*) into nevents from app.synthetic_kitchen_events;
 begin
  perform public.pos118_commit_portion_dine_in_v1(t,b,session_id,actor,shift_id,tab2,null,0,req6,
     jsonb_build_array(new_line),82.5,0,0,82.5);
  raise exception 'insufficient stock accepted';
 exception when raise_exception then if sqlerrm not like 'INSUFFICIENT_STOCK:%' then raise; end if; end;
 if (select count(*) from public.orders)<>nrows or (select count(*) from app.synthetic_kitchen_events)<>nevents
   or (select quantity_on_hand from public.ingredients where id=flat)<>1
   or (select order_id from public.table_bill_sessions where table_id=tab2) is not null
   or exists(select 1 from app.pos118_portion_order_context_v1) or exists(select 1 from app.pos118_portion_line_permit_v1)
 then raise exception 'failed transaction left side effects'; end if;
 update public.ingredients set quantity_on_hand=flat_original where id=flat;
 -- Payment/void paths are not simulated here. Verify ordinary scope actor mismatch fails before any write.
 begin
  perform public.pos118_commit_portion_dine_in_v1(t,b,session_id,owner_id,shift_id,tab2,null,0,req7,
     jsonb_build_array(new_line),82.5,0,0,82.5);
  raise exception 'wrong session actor accepted';
 exception when raise_exception then if sqlerrm<>'PORTION_SCOPE_FORBIDDEN' then raise; end if; end;
 begin
  perform public.pos118_commit_portion_dine_in_v1(t,b,session_id,actor,shift_id,tab2,null,0,req8,
    jsonb_build_array(new_line||'{"claimedUnitPriceSatang":8000}'),80,0,0,80);
  raise exception 'stale declared new rate accepted';
 exception when raise_exception then if sqlerrm<>'PORTION_PRICE_MISMATCH' then raise; end if; end;
end;
$$;
reset role;
select 'POS118 atomic create/append/replay/cancel/clear, immutable snapshot, stock rollback and kitchen outbox PASS' as result;

-- Mixed pilot checkout, a fixed recipe ingredient, per-bowl reduction, discount
-- and tax. Also prove that unrelated legacy checkout retains its old contract.
insert into public.ingredients values
 ('00000000-0000-4000-8000-000000000071','81c69db0-930a-4312-9319-80fcf61b4449','98845064-c288-42ad-bf7c-80185e40c90b','Synthetic fixed ingredient','gram',100,1,1),
 ('00000000-0000-4000-8000-000000000072','00000000-0000-4000-8000-000000000080','00000000-0000-4000-8000-000000000081','Other merchant ingredient','gram',100,1,1);
insert into public.products(id,tenant_id,branch_id,price,metadata,is_active,deleted_at,stock_deduction_mode,name) values
 ('00000000-0000-4000-8000-000000000073','81c69db0-930a-4312-9319-80fcf61b4449','98845064-c288-42ad-bf7c-80185e40c90b',20,'{}',true,null,'recipe_deduction','Synthetic drink'),
 ('00000000-0000-4000-8000-000000000074','00000000-0000-4000-8000-000000000080','00000000-0000-4000-8000-000000000081',30,'{}',true,null,'recipe_deduction','Other merchant food');
insert into public.recipes values
 ('00000000-0000-4000-8000-000000000073','00000000-0000-4000-8000-000000000071','81c69db0-930a-4312-9319-80fcf61b4449','98845064-c288-42ad-bf7c-80185e40c90b',3,false),
 ('44932e7d-5c5e-44d2-a8d2-c610539b042f','00000000-0000-4000-8000-000000000071','81c69db0-930a-4312-9319-80fcf61b4449','98845064-c288-42ad-bf7c-80185e40c90b',2,false),
 ('00000000-0000-4000-8000-000000000074','00000000-0000-4000-8000-000000000072','00000000-0000-4000-8000-000000000080','00000000-0000-4000-8000-000000000081',4,false);
insert into public.shifts values
 ('00000000-0000-4000-8000-000000000082','00000000-0000-4000-8000-000000000080','00000000-0000-4000-8000-000000000081','open');
insert into public.branch_inventory_settings values
 ('00000000-0000-4000-8000-000000000080','00000000-0000-4000-8000-000000000081',false);
set role service_role;
do $$
declare
 t uuid:='81c69db0-930a-4312-9319-80fcf61b4449'; b uuid:='98845064-c288-42ad-bf7c-80185e40c90b';
 actor uuid:='00000000-0000-4000-8000-000000000003'; session_id uuid:='00000000-0000-4000-8000-000000000022';
 shift_id uuid:='00000000-0000-4000-8000-000000000021'; tab uuid:='00000000-0000-4000-8000-000000000031';
 fo uuid:='44932e7d-5c5e-44d2-a8d2-c610539b042f'; flat uuid:='f17d5446-abdf-4ad2-a64e-c02c4df7acc2';
 drink uuid:='00000000-0000-4000-8000-000000000073'; fixed_id uuid:='00000000-0000-4000-8000-000000000071';
 other_t uuid:='00000000-0000-4000-8000-000000000080'; other_b uuid:='00000000-0000-4000-8000-000000000081';
 other_shift uuid:='00000000-0000-4000-8000-000000000082'; other_product uuid:='00000000-0000-4000-8000-000000000074';
 other_stock uuid:='00000000-0000-4000-8000-000000000072';
 l1 uuid:='00000000-0000-4000-8000-000000000061'; l2 uuid:='00000000-0000-4000-8000-000000000062';
 noodle jsonb; regular jsonb; result jsonb; orderid uuid; legacy record; flat_before numeric;
begin
 select quantity_on_hand into flat_before from public.ingredients where id=flat;
 noodle:=jsonb_build_object('lineId',l1,'productId',fo,'quantity',2,'claimedUnitPriceSatang',8250,'priceKind','special',
    'primaryIngredientId',flat,'selections',jsonb_build_array(jsonb_build_object('ingredientId',flat,'portions',2)),'note',null);
 regular:=jsonb_build_object('lineId',l2,'productId',drink,'quantity',1,'claimedUnitPriceSatang',2000,'priceKind','regular',
    'primaryIngredientId',null,'selections','[]'::jsonb,'note',null);
 result:= public.pos118_commit_portion_dine_in_v1(t,b,session_id,actor,shift_id,tab,null,0,
   'pos118-portions-00000000-0000-4000-8000-000000000063',jsonb_build_array(noodle,regular),185,5,12.6,192.6,
   '[{"id":"fixture-tax","amount":12.6}]');
 orderid:=(result->>'orderId')::uuid;
 if (select quantity_on_hand from public.ingredients where id=flat)<>flat_before-4
   or (select quantity_on_hand from public.ingredients where id=fixed_id)<>93
   or (select total_amount from public.orders where id=orderid)<>192.6
   or (select tax_total from public.orders where id=orderid)<>12.6 then raise exception 'mixed fixed recipe or totals'; end if;
 result:=public.pos118_commit_portion_dine_in_v1(t,b,session_id,actor,shift_id,tab,orderid,1,
   'pos118-portions-00000000-0000-4000-8000-000000000064',
   jsonb_build_array(jsonb_build_object('lineId',l1,'productId',fo,'quantity',1,'claimedUnitPriceSatang',8250,'retain',true),
     jsonb_build_object('lineId',l2,'productId',drink,'quantity',1,'claimedUnitPriceSatang',2000,'retain',true)),
   102.5,0,0,102.5);
 if (select quantity_on_hand from public.ingredients where id=flat)<>flat_before-2
   or (select quantity_on_hand from public.ingredients where id=fixed_id)<>95
   or (select count(*) from app.synthetic_kitchen_events where order_id=orderid and action='cancel')<>1
   or (select unit_price from public.order_items where order_id=orderid and product_id=fo)<>82.5
 then raise exception 'partial reduction stock or prior price'; end if;
 -- Non-pilot tenant uses canonical legacy transaction without new snapshot.
 select * into legacy from app.create_pos_order_tx(other_t,other_b,other_shift,actor,'takeaway','storefront',
   null,null,null,null,30,0,0,p_items=>jsonb_build_array(jsonb_build_object('product_id',other_product,'quantity',1,'unit_price',30)),
   p_request_id=>'legacy-other-merchant-fixture');
 if (select quantity_on_hand from public.ingredients where id=other_stock)<>96
   or exists(select 1 from app.pos118_portion_order_v1 where order_id=legacy.order_id)
   or exists(select 1 from public.order_items where order_id=legacy.order_id and metadata ? 'pos118_portion_snapshot')
 then raise exception 'other tenant legacy checkout regressed'; end if;
 begin
  perform public.pos118_commit_portion_dine_in_v1(other_t,other_b,session_id,actor,other_shift,tab,null,0,
    'pos118-portions-00000000-0000-4000-8000-000000000065',jsonb_build_array(noodle),165,0,0,165);
  raise exception 'foreign tenant accepted';
 exception when raise_exception then if sqlerrm<>'PORTION_SCOPE_FORBIDDEN' then raise; end if; end;
end;
$$;
reset role;
select 'POS118 mixed product/fixed recipe, partial cancel, tax, other merchant legacy contract PASS' as result;

-- Stage 7 payment compatibility fixture, read-only live-definition extraction on
-- 2026-12-24. Executes ONLY on this disposable PostgreSQL service. Not a migration.
-- The app routine is the current canonical transaction; the public optical
-- wrapper, API transfer checks, direct fallback, receipts and table closure are
-- separate release gates. Synthetic storefront payment must not re-deduct stock.
create type public.payment_method as enum('cash','transfer');
alter table public.orders add column paid_total numeric(12,2), add column payment_completed_at timestamptz, add column payment_completed_by uuid;
create table public.payments(id uuid primary key default gen_random_uuid(),tenant_id uuid not null,branch_id uuid not null,
 order_id uuid not null references public.orders(id),method public.payment_method not null,amount numeric(12,2) not null,
 reference_no text,received_by uuid not null,request_group_id text);
grant select on public.payments to service_role;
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

  if abs(v_item_subtotal - v_subtotal) > 0.01 then
    raise exception 'ORDER_FINANCIAL_INVARIANT_VIOLATION:ITEM_SUBTOTAL_MISMATCH';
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

revoke all on function app.complete_pos_payment_tx(uuid,uuid,uuid,uuid,jsonb,text) from public,anon,authenticated,service_role;
grant execute on function app.complete_pos_payment_tx(uuid,uuid,uuid,uuid,jsonb,text) to service_role;
set role service_role;
do $$
declare
 t uuid:='81c69db0-930a-4312-9319-80fcf61b4449'; b uuid:='98845064-c288-42ad-bf7c-80185e40c90b';
 actor uuid:='00000000-0000-4000-8000-000000000003'; tab uuid:='00000000-0000-4000-8000-000000000031';
 oid uuid; result record; before_stocks jsonb; before_moves bigint; before_events bigint; payload jsonb;
begin
 select order_id into strict oid from public.table_bill_sessions where tenant_id=t and branch_id=b and table_id=tab;
 if not exists(select 1 from public.orders where id=oid and channel='storefront' and status='queued' and total_amount=102.5) then raise exception 'payment fixture missing current pilot bill'; end if;
 select jsonb_object_agg(id,quantity_on_hand) into before_stocks from public.ingredients where tenant_id=t and branch_id=b;
 select count(*) into before_moves from public.stock_movements where ref_id=oid;
 select count(*) into before_events from app.synthetic_kitchen_events where order_id=oid;
 begin
  perform * from app.complete_pos_payment_tx(t,b,oid,actor,'[{"method":"cash","amount":100}]','synthetic-pos118-invalid');
  raise exception 'wrong total accepted';
 exception when raise_exception then if sqlerrm<>'PAYMENT_TOTAL_MISMATCH' then raise; end if; end;
 if exists(select 1 from public.payments where order_id=oid) or (select status from public.orders where id=oid)<>'queued' then raise exception 'wrong payment left partial state'; end if;
 payload:='[{"method":"cash","amount":102.5}]';
 select * into result from app.complete_pos_payment_tx(t,b,oid,actor,payload,'synthetic-pos118-payment-1');
 if result.order_status<>'completed' or result.total_paid<>102.5 or result.duplicate_request then raise exception 'canonical payment result incorrect'; end if;
 select * into result from app.complete_pos_payment_tx(t,b,oid,actor,payload,'synthetic-pos118-payment-1');
 if not result.duplicate_request or result.total_paid<>102.5 or (select count(*) from public.payments where order_id=oid)<>1 then raise exception 'payment replay duplicated'; end if;
 if (select jsonb_object_agg(id,quantity_on_hand) from public.ingredients where tenant_id=t and branch_id=b) is distinct from before_stocks
  or (select count(*) from public.stock_movements where ref_id=oid)<>before_moves
  or (select count(*) from app.synthetic_kitchen_events where order_id=oid)<>before_events
  or (select paid_total from public.orders where id=oid)<>102.5 then raise exception 'payment changed stock or kitchen again'; end if;
end;
$$;
reset role;
select 'POS118 canonical storefront cash payment exact total, replay, no second stock or kitchen event PASS' as result;

-- Demonstrate the current gross-only reversal defect, then test source-only fix.
alter table public.ingredients add column updated_at timestamptz;
alter table public.orders add column cancelled_by uuid, add column cancelled_reason text,
 add column cash_received numeric, add column change_amount numeric;
CREATE OR REPLACE FUNCTION app.void_order_and_restore_stock_tx(p_tenant_id uuid, p_branch_id uuid, p_order_id uuid, p_actor_user_id uuid, p_reason text DEFAULT 'Cancelled POS bill'::text, p_mark_deleted boolean DEFAULT false)
 RETURNS TABLE(order_id uuid, already_cancelled boolean, restored_ingredient_count integer, restored_quantity numeric)
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'pg_catalog', 'public', 'app', 'extensions'
 SET lock_timeout TO '5s'
AS $function$
DECLARE
  v_order public.orders%ROWTYPE;
  v_request_id text;
  v_restored_count integer := 0;
  v_restored_quantity numeric := 0;
  v_metadata jsonb;
  v_now timestamptz := now();
  rec record;
BEGIN
  SELECT o.* INTO v_order
    FROM public.orders o
   WHERE o.id = p_order_id
     AND o.tenant_id = p_tenant_id
     AND o.branch_id = p_branch_id
   FOR UPDATE;

  IF NOT FOUND THEN
    RAISE EXCEPTION 'ORDER_NOT_FOUND:%', p_order_id;
  END IF;

  already_cancelled := (v_order.status = 'cancelled');

  FOR rec IN
    SELECT sm.ingredient_id,
           round(sum(-sm.quantity_delta), 0)::numeric AS restore_qty
      FROM public.stock_movements sm
     WHERE sm.tenant_id = p_tenant_id
       AND sm.branch_id = p_branch_id
       AND sm.ref_table = 'orders'
       AND sm.ref_id = p_order_id
       AND sm.movement_type = 'sale_deduction'
       AND sm.quantity_delta < 0
     GROUP BY sm.ingredient_id
    HAVING sum(-sm.quantity_delta) > 0
  LOOP
    v_request_id := 'void_restore:' || p_order_id::text || ':' || rec.ingredient_id::text;

    IF NOT EXISTS (
      SELECT 1 FROM public.stock_movements sm
       WHERE sm.tenant_id = p_tenant_id
         AND sm.branch_id = p_branch_id
         AND sm.request_id = v_request_id
    ) THEN
      UPDATE public.ingredients i
         SET quantity_on_hand = round(i.quantity_on_hand + rec.restore_qty, 0),
             updated_at = v_now
       WHERE i.id = rec.ingredient_id
         AND i.tenant_id = p_tenant_id
         AND i.branch_id = p_branch_id;

      IF NOT FOUND THEN
        RAISE EXCEPTION 'INGREDIENT_NOT_FOUND:%', rec.ingredient_id;
      END IF;

      INSERT INTO public.stock_movements (
        tenant_id, branch_id, ingredient_id, movement_type, quantity_delta,
        reason, ref_table, ref_id, created_by, request_id
      ) VALUES (
        p_tenant_id, p_branch_id, rec.ingredient_id, 'sale_void_restore',
        rec.restore_qty,
        coalesce(nullif(trim(p_reason), ''), 'Cancelled POS bill') || ' - stock return',
        'orders', p_order_id, p_actor_user_id, v_request_id
      );

      v_restored_count := v_restored_count + 1;
      v_restored_quantity := v_restored_quantity + rec.restore_qty;
    END IF;
  END LOOP;

  DELETE FROM public.payments p
   WHERE p.tenant_id = p_tenant_id
     AND p.branch_id = p_branch_id
     AND p.order_id = p_order_id;

  v_metadata := coalesce(v_order.metadata, '{}'::jsonb)
    || jsonb_build_object(
      'stock_restored_at', v_now,
      'stock_restored_by', p_actor_user_id,
      'stock_restore_version', 2
    );

  IF p_mark_deleted THEN
    v_metadata := v_metadata || jsonb_build_object(
      'sales_list_deleted', true,
      'sales_list_deleted_at', v_now,
      'sales_list_deleted_by', p_actor_user_id
    );
  END IF;

  UPDATE public.orders
     SET status = 'cancelled',
         cancelled_by = coalesce(cancelled_by, p_actor_user_id),
         cancelled_reason = coalesce(nullif(trim(p_reason), ''), cancelled_reason, 'Cancelled POS bill'),
         payment_completed_at = NULL,
         payment_completed_by = NULL,
         cash_received = NULL,
         change_amount = NULL,
         paid_total = 0,
         metadata = v_metadata,
         updated_at = v_now
   WHERE id = p_order_id
     AND tenant_id = p_tenant_id
     AND branch_id = p_branch_id;

  order_id := p_order_id;
  restored_ingredient_count := v_restored_count;
  restored_quantity := v_restored_quantity;
  RETURN NEXT;
END;
$function$;
revoke all on function app.void_order_and_restore_stock_tx(uuid,uuid,uuid,uuid,text,boolean) from public,anon,authenticated,service_role;
grant execute on function app.void_order_and_restore_stock_tx(uuid,uuid,uuid,uuid,text,boolean) to service_role;
set role service_role;
do $$
declare
 t uuid:='81c69db0-930a-4312-9319-80fcf61b4449'; b uuid:='98845064-c288-42ad-bf7c-80185e40c90b';
 actor uuid:='00000000-0000-4000-8000-000000000003'; tab uuid:='00000000-0000-4000-8000-000000000031';
 oid uuid; result record;
begin
 select order_id into strict oid from public.table_bill_sessions where tenant_id=t and branch_id=b and table_id=tab;
 begin
  select * into result from app.void_order_and_restore_stock_tx(t,b,oid,actor,'synthetic defect reproduction',false);
  if result.restored_quantity<>11 then raise exception 'expected gross-only over-restore was not reproduced: %',result.restored_quantity; end if;
  -- Roll back this deliberately incorrect legacy call (subtransaction).
  raise exception 'SYNTHETIC_GROSS_VOID_REPRODUCED';
 exception when raise_exception then if sqlerrm<>'SYNTHETIC_GROSS_VOID_REPRODUCED' then raise; end if; end;
 if (select status from public.orders where id=oid)<>'completed' or (select count(*) from public.payments where order_id=oid)<>1 then raise exception 'defect simulation was not rolled back'; end if;
end;
$$;
reset role;
\ir ../../docs/ops/POS118-PORTION-VOID-CANDIDATE.sql
set role service_role;
do $$
declare
 t uuid:='81c69db0-930a-4312-9319-80fcf61b4449'; b uuid:='98845064-c288-42ad-bf7c-80185e40c90b';
 actor uuid:='00000000-0000-4000-8000-000000000003'; tab uuid:='00000000-0000-4000-8000-000000000031';
 flat uuid:='f17d5446-abdf-4ad2-a64e-c02c4df7acc2'; fixed_id uuid:='00000000-0000-4000-8000-000000000071';
 oid uuid; cleared uuid; legacy uuid; result record; flat_before numeric; fixed_before numeric;
 other_t uuid:='00000000-0000-4000-8000-000000000080'; other_b uuid:='00000000-0000-4000-8000-000000000081';
 other_stock uuid:='00000000-0000-4000-8000-000000000072';
begin
 select order_id into strict oid from public.table_bill_sessions where tenant_id=t and branch_id=b and table_id=tab;
 select quantity_on_hand into flat_before from public.ingredients where id=flat;
 select quantity_on_hand into fixed_before from public.ingredients where id=fixed_id;
 select * into result from app.void_order_and_restore_stock_tx(t,b,oid,actor,'synthetic net void',false);
 if result.restored_quantity<>7 or result.restored_ingredient_count<>2 or (select quantity_on_hand from public.ingredients where id=flat)<>flat_before+2
   or (select quantity_on_hand from public.ingredients where id=fixed_id)<>fixed_before+5
   or exists(select 1 from public.payments where order_id=oid) or (select status from public.orders where id=oid)<>'cancelled'
   or exists(select 1 from public.stock_movements where ref_id=oid group by ingredient_id having sum(quantity_delta)<>0)
 then raise exception 'net void restored wrong selected stock or payment state'; end if;
 select * into result from app.void_order_and_restore_stock_tx(t,b,oid,actor,'synthetic replay',false);
 if not result.already_cancelled or result.restored_quantity<>0 or (select quantity_on_hand from public.ingredients where id=flat)<>flat_before+2
   or (select quantity_on_hand from public.ingredients where id=fixed_id)<>fixed_before+5 then raise exception 'void replay over-restored'; end if;
 select order_id into strict cleared from public.table_bill_sessions where tenant_id=t and branch_id=b and table_id='00000000-0000-4000-8000-000000000030';
 select * into result from app.void_order_and_restore_stock_tx(t,b,cleared,actor,'synthetic cleared bill',false);
 if result.restored_quantity<>0 or (select quantity_on_hand from public.ingredients where id=flat)<>flat_before+2 then raise exception 'already cleared bill over-restored'; end if;
 select id into strict legacy from public.orders where tenant_id=other_t and branch_id=other_b and request_id='legacy-other-merchant-fixture';
 select * into result from app.void_order_and_restore_stock_tx(other_t,other_b,legacy,actor,'synthetic legacy',false);
 if result.restored_quantity<>4 or (select quantity_on_hand from public.ingredients where id=other_stock)<>100 then raise exception 'legacy other-tenant void changed'; end if;
end;
$$;
reset role;
select 'POS118 scoped net void, prior partial restore, idempotency, cleared bill and unrelated legacy void PASS' as result;

-- Stage 9: real canonical queued-cancel wrapper definition, isolated only.
alter table public.orders add column cancellation_approval_id uuid;
alter table public.payments add column shift_id uuid, add column pos_session_id uuid;
grant update on public.payments to service_role;
alter table public.table_bill_sessions add column closed_by uuid;
create table public.manager_pin_approvals(id uuid primary key,tenant_id uuid not null,branch_id uuid not null,action text not null,target_table text,target_id uuid,expires_at timestamptz,consumed_at timestamptz,requested_by uuid not null);
create table public.table_qr_sessions(id uuid primary key default gen_random_uuid(),tenant_id uuid not null,branch_id uuid not null,table_id uuid not null,table_session_id uuid not null,status text not null);
grant select,insert,update on public.manager_pin_approvals,public.table_qr_sessions to service_role;
CREATE OR REPLACE FUNCTION public.cancel_queued_pos_order_and_restore_stock_tx(p_tenant_id uuid, p_branch_id uuid, p_order_id uuid, p_actor_user_id uuid, p_approval_id uuid, p_reason text)
 RETURNS TABLE(id uuid, order_no text, status text, cancelled_reason text, updated_at timestamp with time zone, table_id uuid, restored_ingredient_count integer, restored_quantity numeric, table_session_closed_count integer, table_released boolean)
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'pg_catalog', 'public', 'app', 'extensions'
 SET lock_timeout TO '5s'
AS $function$
DECLARE
  v_order public.orders%ROWTYPE;
  v_void record;
  v_session_closed_count integer := 0;
  v_table_update_count integer := 0;
BEGIN
  IF p_tenant_id IS NULL OR p_branch_id IS NULL OR p_order_id IS NULL
     OR p_actor_user_id IS NULL OR p_approval_id IS NULL THEN
    RAISE EXCEPTION 'CANCEL_SCOPE_REQUIRED';
  END IF;

  -- A row lock makes the queued-only precondition atomic with void/stock restore:
  -- a concurrently completed payment cannot be voided by this queued-only API.
  SELECT o.* INTO v_order
    FROM public.orders o
   WHERE o.id = p_order_id
     AND o.tenant_id = p_tenant_id
     AND o.branch_id = p_branch_id
   FOR UPDATE;

  IF NOT FOUND THEN
    RAISE EXCEPTION 'ORDER_NOT_FOUND';
  END IF;
  IF v_order.status::text <> 'queued' THEN
    RAISE EXCEPTION 'ORDER_NOT_QUEUED';
  END IF;

  PERFORM 1
    FROM public.manager_pin_approvals a
   WHERE a.id = p_approval_id
     AND a.tenant_id = p_tenant_id
     AND a.branch_id = p_branch_id
     AND a.action::text = 'cancel_bill'
     AND a.target_table = 'orders'
     AND a.target_id = p_order_id
     AND (a.expires_at IS NULL OR a.expires_at > now())
     AND a.consumed_at IS NULL
   FOR UPDATE;
  IF NOT FOUND THEN
    RAISE EXCEPTION 'CANCELLATION_APPROVAL_INVALID';
  END IF;

  -- The existing audited RPC uses the same transaction and performs an
  -- idempotent per-ingredient reversal of sale_deduction ledger entries.
  SELECT * INTO v_void
    FROM app.void_order_and_restore_stock_tx(
      p_tenant_id, p_branch_id, p_order_id, p_actor_user_id,
      COALESCE(NULLIF(trim(p_reason), ''), 'Cancelled POS bill'), false
    );

  IF NOT FOUND OR v_void.already_cancelled THEN
    RAISE EXCEPTION 'ORDER_NOT_QUEUED';
  END IF;

  UPDATE public.orders o
     SET cancellation_approval_id = p_approval_id
   WHERE o.id = p_order_id
     AND o.tenant_id = p_tenant_id
     AND o.branch_id = p_branch_id;

  UPDATE public.manager_pin_approvals a
     SET consumed_at = now()
   WHERE a.id = p_approval_id
     AND a.tenant_id = p_tenant_id
     AND a.branch_id = p_branch_id;

  IF v_order.table_id IS NOT NULL THEN
    -- Close only the session attached to THIS order, never a newer table bill.
    UPDATE public.table_bill_sessions s
       SET status = 'cancelled',
           closed_by = p_actor_user_id,
           closed_at = now()
     WHERE s.tenant_id = p_tenant_id
       AND s.branch_id = p_branch_id
       AND s.order_id = p_order_id
       AND s.status IN ('open', 'ordering', 'pending_payment');
    GET DIAGNOSTICS v_session_closed_count = ROW_COUNT;

    -- A different active table session must never be marked available.
    UPDATE public.dining_tables t
       SET status = 'available'
     WHERE t.tenant_id = p_tenant_id
       AND t.branch_id = p_branch_id
       AND t.id = v_order.table_id
       AND NOT EXISTS (
         SELECT 1 FROM public.table_bill_sessions s
          WHERE s.tenant_id = p_tenant_id
            AND s.branch_id = p_branch_id
            AND s.table_id = t.id
            AND s.status IN ('open', 'ordering', 'pending_payment')
            AND s.closed_at IS NULL
       );
    GET DIAGNOSTICS v_table_update_count = ROW_COUNT;
  END IF;

  RETURN QUERY
  SELECT o.id, o.order_no, o.status::text, o.cancelled_reason, o.updated_at,
         o.table_id, COALESCE(v_void.restored_ingredient_count, 0)::integer,
         COALESCE(v_void.restored_quantity, 0)::numeric,
         v_session_closed_count, (v_table_update_count > 0)
    FROM public.orders o
   WHERE o.id = p_order_id
     AND o.tenant_id = p_tenant_id
     AND o.branch_id = p_branch_id;
END;
$function$;
revoke all on function public.cancel_queued_pos_order_and_restore_stock_tx(uuid,uuid,uuid,uuid,uuid,text) from public,anon,authenticated,service_role;
grant execute on function public.cancel_queued_pos_order_and_restore_stock_tx(uuid,uuid,uuid,uuid,uuid,text) to service_role;
\ir ../../docs/ops/POS118-PORTION-LIFECYCLE-CANDIDATE.sql
do $$begin
 if has_function_privilege('authenticated','public.pos118_close_portion_bill_v1(uuid,uuid,uuid,uuid,uuid,uuid,integer,text,text,bigint,bigint,uuid,text)','EXECUTE')
 or has_function_privilege('anon','public.pos118_close_portion_bill_v1(uuid,uuid,uuid,uuid,uuid,uuid,integer,text,text,bigint,bigint,uuid,text)','EXECUTE')
 or has_table_privilege('authenticated','app.pos118_portion_terminal_v1','SELECT') then raise exception 'terminal authority exposed';end if;
end;$$;
set role service_role;
do $$
declare
 t uuid:='81c69db0-930a-4312-9319-80fcf61b4449'; b uuid:='98845064-c288-42ad-bf7c-80185e40c90b';
 actor uuid:='00000000-0000-4000-8000-000000000003'; sid uuid:='00000000-0000-4000-8000-000000000022';
 sh uuid:='00000000-0000-4000-8000-000000000021'; tab uuid:='00000000-0000-4000-8000-000000000032';
 tab2 uuid:='00000000-0000-4000-8000-000000000033'; fo uuid:='44932e7d-5c5e-44d2-a8d2-c610539b042f';
 flat uuid:='f17d5446-abdf-4ad2-a64e-c02c4df7acc2'; l1 uuid:='00000000-0000-4000-8000-000000000091';
 approval uuid:='00000000-0000-4000-8000-000000000093'; wrong_approval uuid:='00000000-0000-4000-8000-000000000094';
 oid uuid; oid2 uuid; old_session uuid; new_session uuid; receipt jsonb; items jsonb; req text; req2 text; qty numeric; cnt bigint;
begin
 insert into public.dining_tables values(tab,t,b,true,'available'),(tab2,t,b,true,'available');
 insert into public.table_bill_sessions(tenant_id,branch_id,table_id) values(t,b,tab),(t,b,tab2);
 items:=jsonb_build_array(jsonb_build_object('lineId',l1,'productId',fo,'quantity',1,'claimedUnitPriceSatang',8250,'priceKind','special',
 'primaryIngredientId',flat,'selections',jsonb_build_array(jsonb_build_object('ingredientId',flat,'portions',2)),'note',null));
 receipt:=public.pos118_commit_portion_dine_in_v1(t,b,sid,actor,sh,tab,null,0,'pos118-portions-00000000-0000-4000-8000-000000000095',items,82.5,0,0,82.5);
 oid:=(receipt->>'orderId')::uuid;req:='pos118-close-'||oid::text||'-1';
 select id into old_session from public.table_bill_sessions where order_id=oid;
 insert into public.table_qr_sessions(tenant_id,branch_id,table_id,table_session_id,status) values(t,b,tab,old_session,'active');
 select quantity_on_hand into qty from public.ingredients where id=flat;
 select count(*) into cnt from app.synthetic_kitchen_events where order_id=oid;
 begin
  perform * from app.complete_pos_payment_tx(t,b,oid,actor,'[{"method":"cash","amount":82.5}]','legacy-bypass');
  raise exception 'legacy payment bypass';
 exception when raise_exception then if sqlerrm<>'PORTION_TERMINAL_REQUIRES_SCOPED_WRITE' then raise;end if;end;
 begin
  perform public.pos118_close_portion_bill_v1(t,b,sid,actor,sh,oid,2,'pos118-close-'||oid::text||'-2','cash',8250,10000,null,null);
  raise exception 'stale terminal revision';
 exception when raise_exception then if sqlerrm<>'PORTION_ORDER_REVISION_CONFLICT' then raise;end if;end;
 begin
  perform public.pos118_close_portion_bill_v1(t,b,sid,actor,sh,oid,1,req,'cash',7000,10000,null,null);
  raise exception 'wrong terminal amount';
 exception when raise_exception then if sqlerrm<>'PORTION_ORDER_REVISION_CONFLICT' then raise;end if;end;
 receipt:=public.pos118_close_portion_bill_v1(t,b,sid,actor,sh,oid,1,req,'cash',8250,10000,null,null);
 if receipt->>'status'<>'completed' or (receipt->>'duplicate_request')::boolean or (select count(*) from public.payments where order_id=oid)<>1
  or (select quantity_on_hand from public.ingredients where id=flat)<>qty or (select count(*) from app.synthetic_kitchen_events where order_id=oid)<>cnt
  or (select status from public.table_bill_sessions where id=old_session)<>'closed'
  or (select status from public.table_qr_sessions where table_session_id=old_session)<>'expired'
  or not exists(select 1 from public.payments where order_id=oid and shift_id=sh and pos_session_id=sid)
  or (select cash_received from public.orders where id=oid)<>100 or (select change_amount from public.orders where id=oid)<>17.5
 then raise exception 'terminal cash result/stock/session incorrect';end if;
 -- A later customer has opened a completely different session on table 32.
 insert into public.table_bill_sessions(tenant_id,branch_id,table_id) values(t,b,tab) returning id into new_session;
 insert into public.table_qr_sessions(tenant_id,branch_id,table_id,table_session_id,status) values(t,b,tab,new_session,'active');
 update public.dining_tables set status='ordering' where id=tab;
 receipt:=public.pos118_close_portion_bill_v1(t,b,sid,actor,sh,oid,1,req,'cash',8250,10000,null,null);
 if not (receipt->>'duplicate_request')::boolean or (select count(*) from public.payments where order_id=oid)<>1
  or (select status from public.table_bill_sessions where id=new_session)<>'open'
  or (select status from public.table_qr_sessions where table_session_id=new_session)<>'active'
  or (select status from public.dining_tables where id=tab)<>'ordering' then raise exception 'replay affected new table';end if;
 begin
  perform public.pos118_close_portion_bill_v1(t,b,sid,actor,sh,oid,1,req,'cash',8250,9000,null,null);
  raise exception 'changed replay accepted';
 exception when raise_exception then if sqlerrm<>'PORTION_TERMINAL_CONFLICT' then raise;end if;end;
 receipt:=public.pos118_commit_portion_dine_in_v1(t,b,sid,actor,sh,tab2,null,0,'pos118-portions-00000000-0000-4000-8000-000000000096',items,82.5,0,0,82.5);
 oid2:=(receipt->>'orderId')::uuid;req2:='pos118-close-'||oid2::text||'-1';
 insert into public.manager_pin_approvals values(approval,t,b,'cancel_bill','orders',oid2,now()+interval '1 hour',null,actor),
 (wrong_approval,t,b,'cancel_bill','orders',oid,now()+interval '1 hour',null,actor);
 begin
  perform public.pos118_close_portion_bill_v1(t,b,sid,actor,sh,oid2,1,req2,'cancel',8250,null,wrong_approval,'fixture');
  raise exception 'approval crossed order';
 exception when raise_exception then if sqlerrm<>'CANCELLATION_APPROVAL_INVALID' then raise;end if;end;
 update public.manager_pin_approvals set requested_by='00000000-0000-4000-8000-000000000099' where id=approval;
 begin
  perform public.pos118_close_portion_bill_v1(t,b,sid,actor,sh,oid2,1,req2,'cancel',8250,null,approval,'fixture');
  raise exception 'approval crossed cashier';
 exception when raise_exception then if sqlerrm<>'CANCELLATION_APPROVAL_INVALID' then raise;end if;end;
 update public.manager_pin_approvals set requested_by=actor where id=approval;
 if exists(select 1 from app.pos118_portion_terminal_context_v1) then raise exception 'failed terminal leaked context';end if;
 receipt:=public.pos118_close_portion_bill_v1(t,b,sid,actor,sh,oid2,1,req2,'cancel',8250,null,approval,'fixture');
 if receipt->>'status'<>'cancelled' or (select quantity_on_hand from public.ingredients where id=flat)<>qty
  or (select consumed_at from public.manager_pin_approvals where id=approval) is null
  or (select status from public.table_bill_sessions where order_id=oid2)<>'cancelled'
 then raise exception 'approved cancel failed';end if;
 receipt:=public.pos118_close_portion_bill_v1(t,b,sid,actor,sh,oid2,1,req2,'cancel',8250,null,approval,'fixture');
 if not (receipt->>'duplicate_request')::boolean or (select quantity_on_hand from public.ingredients where id=flat)<>qty
  or exists(select 1 from app.pos118_portion_terminal_context_v1) then raise exception 'cancel replay restored again';end if;
end;$$;
reset role;
select 'POS118 revision-bound cash/cancel, PIN, no direct bypass, exact replay and new table isolation PASS' as result;

-- Stage 10: owner-confirmed kitchen continues after cash. Real live trigger
-- definitions, minimal synthetic kitchen/print tables; no physical printer.
create table public.kitchen_tickets(
 id uuid primary key default gen_random_uuid(),tenant_id uuid not null,branch_id uuid not null,order_id uuid not null,
 event_key text not null,event_type text not null,status text not null,
 metadata jsonb not null default '{}',updated_at timestamptz not null default now(),
 unique(tenant_id,branch_id,event_key)
);
create table public.print_jobs(
 id uuid primary key default gen_random_uuid(),tenant_id uuid not null,branch_id uuid not null,order_id uuid not null,
 kitchen_ticket_id uuid,status text not null,failed_at timestamptz,last_error text,claimed_by_agent_id uuid,
 claimed_at timestamptz,claim_expires_at timestamptz,updated_at timestamptz not null default now(),metadata jsonb not null default '{}'
);
grant select,insert,update on public.kitchen_tickets,public.print_jobs to service_role;
\ir ../../docs/ops/POS118-PORTION-KITCHEN-BASELINE-FIXTURE.sql
create trigger trg_orders_cancel_approval before update on public.orders
 for each row execute function app.enforce_order_cancellation_approval();
create trigger trg_order_cancel_kitchen_route after update of status on public.orders
 for each row execute function app.route_cancelled_order_to_kitchen();
create trigger trg_orders_finalize_dine_in_kitchen after update of status on public.orders
 for each row execute function app.finalize_dine_in_kitchen_on_order_terminal();
create trigger trg_kitchen_ticket_terminal_dine_in_guard before insert or update of status on public.kitchen_tickets
 for each row execute function app.guard_terminal_dine_in_kitchen_ticket();
-- Mock ONLY router persistence. Production enqueue also chooses routing/zone
-- and stores item snapshots; physical routing is a separate real UAT gate.
create or replace function app.enqueue_kitchen_order(p_tenant_id uuid,p_branch_id uuid,p_order_id uuid,p_event_key text,p_action text,p_order_item_ids uuid[])
returns table(kitchen_ticket_id uuid,zone_id uuid,print_job_id uuid,queue_no integer,round_no integer)
language plpgsql as $$
declare v_tid uuid;
begin
 insert into app.synthetic_kitchen_events values(p_order_id,p_event_key,p_action,p_order_item_ids) on conflict do nothing;
 insert into public.kitchen_tickets(tenant_id,branch_id,order_id,event_key,event_type,status)
  values(p_tenant_id,p_branch_id,p_order_id,p_event_key,p_action,'queued') on conflict(tenant_id,branch_id,event_key) do nothing;
 select k.id into v_tid from public.kitchen_tickets k where k.tenant_id=p_tenant_id and k.branch_id=p_branch_id and k.event_key=p_event_key;
 return query select v_tid,gen_random_uuid(),null::uuid,1,1;
end;$$;
\ir ../../docs/ops/POS118-PORTION-KITCHEN-TERMINAL-CANDIDATE.sql
do $$begin
 if has_function_privilege('authenticated','app.pos118_portion_kitchen_terminal_mode_v1(uuid,uuid,uuid)','EXECUTE')
  or has_function_privilege('anon','app.pos118_portion_kitchen_terminal_mode_v1(uuid,uuid,uuid)','EXECUTE')
  or has_function_privilege('service_role','app.pos118_portion_kitchen_terminal_mode_v1(uuid,uuid,uuid)','EXECUTE')
 then raise exception 'kitchen mode helper exposed';end if;
end;$$;
set role service_role;
do $$
declare
 t uuid:='81c69db0-930a-4312-9319-80fcf61b4449'; b uuid:='98845064-c288-42ad-bf7c-80185e40c90b';
 actor uuid:='00000000-0000-4000-8000-000000000003'; sid uuid:='00000000-0000-4000-8000-000000000022';
 sh uuid:='00000000-0000-4000-8000-000000000021'; tab uuid:='00000000-0000-4000-8000-000000000034';
 tab2 uuid:='00000000-0000-4000-8000-000000000035'; fo uuid:='44932e7d-5c5e-44d2-a8d2-c610539b042f';
 flat uuid:='f17d5446-abdf-4ad2-a64e-c02c4df7acc2'; l1 uuid:='00000000-0000-4000-8000-000000000101';
 approval uuid:='00000000-0000-4000-8000-000000000102';
 ot uuid:='00000000-0000-4000-8000-000000000080'; ob uuid:='00000000-0000-4000-8000-000000000081';
 oid uuid; oid2 uuid; old_ticket uuid; cancel_ticket uuid; paid_ticket uuid; pending_job uuid; legacy_id uuid; legacy_ticket uuid;
 receipt jsonb; items jsonb; req text; req2 text;
begin
 insert into public.dining_tables values(tab,t,b,true,'available'),(tab2,t,b,true,'available');
 insert into public.table_bill_sessions(tenant_id,branch_id,table_id) values(t,b,tab),(t,b,tab2);
 items:=jsonb_build_array(jsonb_build_object('lineId',l1,'productId',fo,'quantity',1,'claimedUnitPriceSatang',8250,'priceKind','special',
 'primaryIngredientId',flat,'selections',jsonb_build_array(jsonb_build_object('ingredientId',flat,'portions',2)),'note',null));
 receipt:=public.pos118_commit_portion_dine_in_v1(t,b,sid,actor,sh,tab,null,0,'pos118-portions-00000000-0000-4000-8000-000000000103',items,82.5,0,0,82.5);
 oid:=(receipt->>'orderId')::uuid;req:='pos118-close-'||oid::text||'-1';
 select id into strict paid_ticket from public.kitchen_tickets where order_id=oid and event_type='new';
 insert into public.print_jobs(tenant_id,branch_id,order_id,kitchen_ticket_id,status) values(t,b,oid,paid_ticket,'pending') returning id into pending_job;
 receipt:=public.pos118_close_portion_bill_v1(t,b,sid,actor,sh,oid,1,req,'cash',8250,10000,null,null);
 if receipt->>'status'<>'completed' or (select status from public.kitchen_tickets where id=paid_ticket)<>'queued'
  or (select status from public.print_jobs where id=pending_job)<>'pending'
 then raise exception 'paid bill erased pending kitchen work';end if;
 -- Existing kitchen progress continues independently after settlement.
 update public.kitchen_tickets set status='acknowledged' where id=paid_ticket;
 update public.kitchen_tickets set status='preparing' where id=paid_ticket;
 if (select status from public.kitchen_tickets where id=paid_ticket)<>'preparing' then raise exception 'paid ticket preparation blocked';end if;
 update public.kitchen_tickets set status='ready' where id=paid_ticket;
 if (select status from public.kitchen_tickets where id=paid_ticket)<>'ready' then raise exception 'paid ticket readiness blocked';end if;
 -- Never allow new food to be appended after payment via a new kitchen event.
 insert into public.kitchen_tickets(tenant_id,branch_id,order_id,event_key,event_type,status) values(t,b,oid,'fixture-late-new','new','queued');
 if (select status from public.kitchen_tickets where event_key='fixture-late-new')<>'cancelled' then raise exception 'new paid ticket allowed';end if;
 insert into public.kitchen_tickets(tenant_id,branch_id,order_id,event_key,event_type,status) values(t,b,oid,'fixture-late-ready','new','ready');
 if (select status from public.kitchen_tickets where event_key='fixture-late-ready')<>'cancelled' then raise exception 'ready paid ticket allowed';end if;
 receipt:=public.pos118_close_portion_bill_v1(t,b,sid,actor,sh,oid,1,req,'cash',8250,10000,null,null);
 if not (receipt->>'duplicate_request')::boolean or (select status from public.kitchen_tickets where id=paid_ticket)<>'ready'
  or (select status from public.print_jobs where id=pending_job)<>'pending' then raise exception 'cash replay affected kitchen';end if;
 receipt:=public.pos118_commit_portion_dine_in_v1(t,b,sid,actor,sh,tab2,null,0,'pos118-portions-00000000-0000-4000-8000-000000000104',items,82.5,0,0,82.5);
 oid2:=(receipt->>'orderId')::uuid;req2:='pos118-close-'||oid2::text||'-1';
 select id into strict old_ticket from public.kitchen_tickets where order_id=oid2 and event_type='new';
 insert into public.print_jobs(tenant_id,branch_id,order_id,kitchen_ticket_id,status) values(t,b,oid2,old_ticket,'pending');
 insert into public.manager_pin_approvals values(approval,t,b,'cancel_bill','orders',oid2,now()+interval '1 hour',null,actor);
 receipt:=public.pos118_close_portion_bill_v1(t,b,sid,actor,sh,oid2,1,req2,'cancel',8250,null,approval,'fixture');
 select id into strict cancel_ticket from public.kitchen_tickets where order_id=oid2 and event_key='order:'||oid2::text||':cancel';
 if receipt->>'status'<>'cancelled' or (select status from public.kitchen_tickets where id=old_ticket)<>'cancelled'
  or (select status from public.print_jobs where kitchen_ticket_id=old_ticket)<>'failed'
  or (select status from public.kitchen_tickets where id=cancel_ticket)<>'queued'
 then raise exception 'cancel did not preserve canonical cancel ticket and suppress old work';end if;
 -- Fresh API dispatch uses canonical event key; duplicate router returns same ticket.
 perform * from app.enqueue_kitchen_order(t,b,oid2,'order:'||oid2::text||':cancel','cancel',null);
 if (select count(*) from public.kitchen_tickets where order_id=oid2 and event_type='cancel')<>1
 then raise exception 'duplicate cancel event';end if;
 insert into public.print_jobs(tenant_id,branch_id,order_id,kitchen_ticket_id,status) values(t,b,oid2,cancel_ticket,'pending');
 receipt:=public.pos118_close_portion_bill_v1(t,b,sid,actor,sh,oid2,1,req2,'cancel',8250,null,approval,'fixture');
 if not (receipt->>'duplicate_request')::boolean or (select status from public.print_jobs where kitchen_ticket_id=cancel_ticket)<>'pending'
 then raise exception 'cancel replay changed new print job';end if;
 -- Unrelated tenant retains original terminalization behavior.
 insert into public.orders(tenant_id,branch_id,shift_id,order_no,order_type,channel,subtotal,total_amount,status,created_by)
 values(ot,ob,sh,'OTHER-KITCHEN-TERMINAL','dine_in','storefront',10,10,'queued',actor) returning id into legacy_id;
 insert into public.kitchen_tickets(tenant_id,branch_id,order_id,event_key,event_type,status) values(ot,ob,legacy_id,'other-fixture-new','new','queued') returning id into legacy_ticket;
 insert into public.print_jobs(tenant_id,branch_id,order_id,kitchen_ticket_id,status) values(ot,ob,legacy_id,legacy_ticket,'pending');
 update public.orders set status='completed' where id=legacy_id;
 if (select status from public.kitchen_tickets where id=legacy_ticket)<>'cancelled'
 or (select status from public.print_jobs where kitchen_ticket_id=legacy_ticket)<>'failed'
 then raise exception 'nonpilot behavior changed';end if;
end;$$;
reset role;
select 'POS118 paid kitchen continuation, canonical cancel event, pending print preservation, and nonpilot isolation PASS' as result;
