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
