-- POS-118 only: recycle customer-facing kitchen queue numbers when cashier bills and food work are clear.
-- Existing order, event, ticket IDs, historical queue numbers, rounds and receipts are unchanged.
-- Install only after exact-head CI, review and owner-approved migration release.
begin;
set local lock_timeout='750ms';

create or replace function app.pos118_kitchen_queue_idle_v1(p_current_order uuid)
returns boolean language sql volatile security invoker set search_path=pg_catalog,public,app
as $q$
  select exists (
    select 1 from public.tenant_data_lifecycle l
      where l.tenant_id='81c69db0-930a-4312-9319-80fcf61b4449' and l.data_home='primary'
      and l.desired_data_home='primary' and l.migration_status='idle' and not l.access_locked
  )
  and not exists (
    select 1 from public.orders o where o.tenant_id='81c69db0-930a-4312-9319-80fcf61b4449' and o.branch_id='98845064-c288-42ad-bf7c-80185e40c90b'
      and o.status not in ('completed','cancelled')
      and (p_current_order is null or o.id<>p_current_order)
  )
  and not exists (
    select 1 from public.kitchen_tickets k where k.tenant_id='81c69db0-930a-4312-9319-80fcf61b4449' and k.branch_id='98845064-c288-42ad-bf7c-80185e40c90b'
      and k.event_type in ('new','add') and k.status in ('queued','acknowledged','preparing')
  )
  and not exists (
    select 1 from public.table_bill_sessions s where s.tenant_id='81c69db0-930a-4312-9319-80fcf61b4449' and s.branch_id='98845064-c288-42ad-bf7c-80185e40c90b'
      and s.status in ('open','ordering','pending_payment')
      and (s.order_id is not null or s.status='pending_payment')
      and (p_current_order is null or s.order_id is distinct from p_current_order)
  )
  and not exists (
    select 1 from public.table_qr_orders q where q.tenant_id='81c69db0-930a-4312-9319-80fcf61b4449' and q.branch_id='98845064-c288-42ad-bf7c-80185e40c90b'
      and q.review_status='pending_pos_review'
      and (p_current_order is null or q.order_id is distinct from p_current_order)
  );
$q$;
revoke all on function app.pos118_kitchen_queue_idle_v1(uuid) from public,anon,authenticated,service_role;

-- Nonblocking final-bill hook: never hold up checkout if a ticket is being allocated.
create or replace function app.pos118_kitchen_queue_reset_if_idle_v1()
returns trigger language plpgsql security definer set search_path=pg_catalog,public,app
as $q$
declare
  v_date date:=timezone('Asia/Bangkok',now())::date;
  v_last integer;
begin
  if new.tenant_id is distinct from '81c69db0-930a-4312-9319-80fcf61b4449'::uuid or new.branch_id is distinct from '98845064-c288-42ad-bf7c-80185e40c90b'::uuid then
    return new;
  end if;
  if not pg_try_advisory_xact_lock(hashtextextended('pos118-kitchen-queue-cycle:98845064-c288-42ad-bf7c-80185e40c90b',0)) then return new; end if;
  select c.last_queue_no into v_last from public.kitchen_queue_counters c
   where c.tenant_id=new.tenant_id and c.branch_id=new.branch_id and c.business_date=v_date
   for update skip locked;
  if found and v_last>0 and app.pos118_kitchen_queue_idle_v1(null) then
    update public.kitchen_queue_counters c set last_queue_no=0,updated_at=now()
      where c.tenant_id=new.tenant_id and c.branch_id=new.branch_id and c.business_date=v_date;
  end if;
  return new;
end;
$q$;
revoke all on function app.pos118_kitchen_queue_reset_if_idle_v1() from public,anon,authenticated,service_role;

-- Scoped authoritative allocator runs before the unchanged shared queue trigger.
-- Same business day key as standard CpiPOS, plus a branch lock across day boundaries.
create or replace function app.pos118_assign_kitchen_queue_v1()
returns trigger language plpgsql security definer set search_path=pg_catalog,public,app
as $q$
declare
  v_date date;
  v_existing integer;
  v_last integer;
  v_active_max integer;
begin
  if new.tenant_id is distinct from '81c69db0-930a-4312-9319-80fcf61b4449'::uuid or new.branch_id is distinct from '98845064-c288-42ad-bf7c-80185e40c90b'::uuid then
    return new;
  end if;
  if not exists(select 1 from public.tenant_data_lifecycle l where l.tenant_id=new.tenant_id
    and l.data_home='primary' and l.desired_data_home='primary' and l.migration_status='idle' and not l.access_locked) then
    return new;
  end if;
  perform pg_advisory_xact_lock(hashtextextended('pos118-kitchen-queue-cycle:98845064-c288-42ad-bf7c-80185e40c90b',0));
  -- Preserve the first queue number for every round/zone/retry of the same order.
  select k.queue_no into v_existing from public.kitchen_tickets k
    where k.tenant_id=new.tenant_id and k.branch_id=new.branch_id and k.order_id=new.order_id
    and k.queue_no is not null order by k.created_at,k.id limit 1;
  if v_existing is not null then
    if new.event_type in ('new','add') and exists (
      select 1 from public.kitchen_tickets k join public.orders o
        on o.id=k.order_id and o.tenant_id=k.tenant_id and o.branch_id=k.branch_id
      where k.tenant_id=new.tenant_id and k.branch_id=new.branch_id and k.order_id<>new.order_id
      and k.queue_no=v_existing and (o.status not in ('completed','cancelled')
        or (k.event_type in ('new','add') and k.status in ('queued','acknowledged','preparing')))
    ) then
      raise exception 'POS118_ACTIVE_QUEUE_NUMBER_CONFLICT';
    end if;
    new.queue_no:=v_existing;
    return new;
  end if;
  if new.event_type not in ('new','add') and new.queue_no is not null then return new; end if;
  v_date:=timezone('Asia/Bangkok',coalesce(new.created_at,now()))::date;
  insert into public.kitchen_queue_counters(tenant_id,branch_id,business_date,last_queue_no,updated_at)
    values(new.tenant_id,new.branch_id,v_date,0,now()) on conflict(tenant_id,branch_id,business_date) do nothing;
  select c.last_queue_no into strict v_last from public.kitchen_queue_counters c
    where c.tenant_id=new.tenant_id and c.branch_id=new.branch_id and c.business_date=v_date for update;
  if new.event_type in ('new','add') and app.pos118_kitchen_queue_idle_v1(new.order_id) then
    v_last:=0;
  end if;
  -- Cover open/paid-but-still-cooking orders from the previous Bangkok day as well.
  select greatest(
    coalesce((select max(k.queue_no) from public.kitchen_tickets k
      where k.tenant_id=new.tenant_id and k.branch_id=new.branch_id
      and k.event_type in ('new','add') and k.status in ('queued','acknowledged','preparing')),0),
    coalesce((select max(k.queue_no) from public.orders o join public.kitchen_tickets k
      on k.order_id=o.id and k.tenant_id=o.tenant_id and k.branch_id=o.branch_id
      where o.tenant_id=new.tenant_id and o.branch_id=new.branch_id and o.status not in ('completed','cancelled')),0)
  ) into v_active_max;
  new.queue_no:=greatest(v_last,v_active_max)+1;
  update public.kitchen_queue_counters c set last_queue_no=new.queue_no,updated_at=now()
    where c.tenant_id=new.tenant_id and c.branch_id=new.branch_id and c.business_date=v_date;
  return new;
end;
$q$;
revoke all on function app.pos118_assign_kitchen_queue_v1() from public,anon,authenticated,service_role;

create trigger a0_pos118_assign_kitchen_queue before insert on public.kitchen_tickets
  for each row when (new.tenant_id='81c69db0-930a-4312-9319-80fcf61b4449'::uuid and new.branch_id='98845064-c288-42ad-bf7c-80185e40c90b'::uuid) execute function app.pos118_assign_kitchen_queue_v1();

create trigger zz_pos118_queue_reset_order after update of status on public.orders
  for each row when (new.tenant_id='81c69db0-930a-4312-9319-80fcf61b4449'::uuid and new.branch_id='98845064-c288-42ad-bf7c-80185e40c90b'::uuid and old.status is distinct from new.status and new.status in ('completed','cancelled'))
  execute function app.pos118_kitchen_queue_reset_if_idle_v1();

create trigger zz_pos118_queue_reset_ticket after update of status on public.kitchen_tickets
  for each row when (new.tenant_id='81c69db0-930a-4312-9319-80fcf61b4449'::uuid and new.branch_id='98845064-c288-42ad-bf7c-80185e40c90b'::uuid and old.status is distinct from new.status and new.status in ('ready','cancelled'))
  execute function app.pos118_kitchen_queue_reset_if_idle_v1();

create trigger zz_pos118_queue_reset_table after update of status on public.table_bill_sessions
  for each row when (new.tenant_id='81c69db0-930a-4312-9319-80fcf61b4449'::uuid and new.branch_id='98845064-c288-42ad-bf7c-80185e40c90b'::uuid and old.status is distinct from new.status and new.status not in ('open','ordering','pending_payment'))
  execute function app.pos118_kitchen_queue_reset_if_idle_v1();

create trigger zz_pos118_queue_reset_review after update of review_status on public.table_qr_orders
  for each row when (new.tenant_id='81c69db0-930a-4312-9319-80fcf61b4449'::uuid and new.branch_id='98845064-c288-42ad-bf7c-80185e40c90b'::uuid and old.review_status='pending_pos_review' and new.review_status is distinct from old.review_status)
  execute function app.pos118_kitchen_queue_reset_if_idle_v1();

commit;
