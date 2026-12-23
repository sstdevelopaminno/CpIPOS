-- REVIEW/REHEARSAL ONLY. Do not install on PRIMARY.
-- First kitchen dispatch and full unpaid cancellation only. Existing ordinary
-- routes remain unchanged. No physical printing or kitchen configuration.
begin;
-- Read-only available table selection, independently session/branch scoped.
-- Never trust the snapshot as mutation authority; create_order rechecks locks.
create function public.pos118_available_tables_v1(p_session uuid)
returns jsonb language plpgsql stable security invoker set search_path=pg_catalog,public,app as $fn$
declare e record; n bigint; result jsonb;
begin
 if current_user<>'service_role' then raise exception 'POS118_TABLE_SCOPE_DENIED' using errcode='42501'; end if;
 select * into e from app.pos118_order_session_scope_v1(p_session,false);
 if not found then raise exception 'POS118_TABLE_SCOPE_DENIED' using errcode='42501'; end if;
 select count(*),coalesce(jsonb_agg(jsonb_build_object('id',x.id,'code',x.table_code,'name',x.table_name)
     order by x.table_code,x.id),'[]'::jsonb) into n,result
 from (select t.id,t.table_code,t.table_name from public.dining_tables t
   where t.tenant_id=e.tenant_id and t.branch_id=e.branch_id and t.is_active is true and t.status='available'
    and not exists(select 1 from public.table_bill_sessions q where q.tenant_id=t.tenant_id and q.branch_id=t.branch_id
      and q.table_id=t.id and q.status in ('open','ordering','pending_payment'))
    and not exists(select 1 from public.table_qr_sessions q where q.tenant_id=t.tenant_id and q.branch_id=t.branch_id
      and q.table_id=t.id and q.status='active')
   order by t.table_code,t.id limit 101) x;
 if n>100 then raise exception 'POS118_TABLE_CATALOG_LIMIT'; end if;
 return result;
end;
$fn$;
revoke all on function public.pos118_available_tables_v1(uuid) from public,anon,authenticated,service_role;
grant execute on function public.pos118_available_tables_v1(uuid) to service_role;

-- Same-session manager cancellation, with immutable total and canonical
-- session->table->order lock ordering. Replay is exactly the original void.
create function public.pos118_cancel_unpaid_dine_in_v1(p_session uuid,p_order uuid,p_expected_total_satang bigint)
returns jsonb language plpgsql security invoker set search_path=pg_catalog,public,app set lock_timeout='5s' as $fn$
declare e record; o record; v jsonb;
begin
 if current_user<>'service_role' or p_order is null or p_expected_total_satang is null or p_expected_total_satang<=0
 then raise exception 'POS118_VOID_SCOPE_DENIED' using errcode='42501'; end if;
 select * into e from app.pos118_lock_order_scope_v1(p_session,true);
 if not found then raise exception 'POS118_VOID_SCOPE_DENIED' using errcode='42501'; end if;
 perform app.pos118_prelock_table_v1(p_order,e.shift_id,p_session);
 select x.* into o from public.orders x where x.id=p_order and x.tenant_id=e.tenant_id and x.branch_id=e.branch_id
   and x.device_code='POS-118' and x.shift_id=e.shift_id and x.pos_session_id=p_session and x.order_type='dine_in'
   and x.metadata ? 'pos118_order_v1' and x.metadata ? 'pos118_table_session_v1' for update;
 if not found then raise exception 'POS118_VOID_SCOPE_DENIED' using errcode='42501'; end if;
 if o.grand_total*100 is distinct from p_expected_total_satang::numeric then raise exception 'POS118_VOID_CONFLICT'; end if;
 v:=public.pos118_unpaid_void_v1(p_session,o.id);
 return v||jsonb_build_object('status','cancelled','total_satang',p_expected_total_satang);
end;
$fn$;
revoke all on function public.pos118_cancel_unpaid_dine_in_v1(uuid,uuid,bigint) from public,anon,authenticated,service_role;
grant execute on function public.pos118_cancel_unpaid_dine_in_v1(uuid,uuid,bigint) to service_role;

create table app.pos118_kitchen_event_permits_v1(
 tx_id bigint not null,order_id uuid not null,event_type text not null check(event_type in ('new','cancel')),
 primary key(tx_id,order_id,event_type));
alter table app.pos118_kitchen_event_permits_v1 enable row level security;
revoke all on app.pos118_kitchen_event_permits_v1 from public,anon,authenticated,service_role;
grant select,insert,delete on app.pos118_kitchen_event_permits_v1 to service_role;

-- Immutable route and line evidence independent of later route edits/KDS status.
create table app.pos118_kitchen_line_v1(
 tenant_id uuid not null check(tenant_id='81c69db0-930a-4312-9319-80fcf61b4449'),
 branch_id uuid not null check(branch_id='98845064-c288-42ad-bf7c-80185e40c90b'),
 order_id uuid not null references public.orders(id),
 order_item_id uuid not null references public.order_items(id),
 original_ticket_id uuid not null references public.kitchen_tickets(id),
 zone_id uuid not null,queue_no int not null check(queue_no>0),round_no int not null check(round_no>0),
 product_id uuid not null,product_name text not null,category_name text not null,
 quantity numeric not null check(quantity>0),notes text,
 primary key(order_id,order_item_id));
alter table app.pos118_kitchen_line_v1 enable row level security;
revoke all on app.pos118_kitchen_line_v1 from public,anon,authenticated,service_role;
grant select,insert on app.pos118_kitchen_line_v1 to service_role;

-- No cross-terminal legacy new/add/reprint/cancel ticket insertion against
-- marked orders. Allow only the deterministic event inside its transaction.
-- KDS status changes are not authorization to create tickets.
create function app.pos118_guard_kitchen_ticket_insert_v1() returns trigger
language plpgsql security definer set search_path=pg_catalog,public,app as $fn$
begin
 if new.tenant_id='81c69db0-930a-4312-9319-80fcf61b4449'
   and new.branch_id='98845064-c288-42ad-bf7c-80185e40c90b'
   and exists(select 1 from public.orders o where o.id=new.order_id and o.tenant_id=new.tenant_id
     and o.branch_id=new.branch_id and o.device_code='POS-118' and o.metadata ? 'pos118_order_v1')
 then
   if new.event_type not in ('new','cancel')
      or new.event_key is distinct from 'pos118:'||new.order_id::text||':'||new.event_type
      or not exists(select 1 from app.pos118_kitchen_event_permits_v1 p
        where p.tx_id=txid_current() and p.order_id=new.order_id and p.event_type=new.event_type)
   then raise exception 'POS118_KITCHEN_EVENT_PERMIT_REQUIRED'; end if;
 end if;
 return new;
end;
$fn$;
revoke all on function app.pos118_guard_kitchen_ticket_insert_v1() from public,anon,authenticated,service_role;
create trigger trg_pos118_guard_kitchen_ticket_insert_v1 before insert on public.kitchen_tickets
for each row execute function app.pos118_guard_kitchen_ticket_insert_v1();

-- Same canonical order/stock transaction, first ticket only. Derive the event
-- from the committed identity; validate every order line is represented once.
-- No retro-dispatch of an old order when a response is uncertain or config changes.
create function public.pos118_create_kitchen_order_v1(p_session uuid,p_request uuid,p_type text,p_table uuid,
 p_lines jsonb,p_discount_satang bigint,p_expected_total_satang bigint)
returns jsonb language plpgsql security invoker set search_path=pg_catalog,public,app set lock_timeout='5s' as $fn$
declare created jsonb; oid uuid; t constant uuid:='81c69db0-930a-4312-9319-80fcf61b4449';
 b constant uuid:='98845064-c288-42ad-bf7c-80185e40c90b'; event text; n bigint; line_count bigint;
begin
 if current_user<>'service_role' then raise exception 'POS118_KITCHEN_SCOPE_DENIED' using errcode='42501'; end if;
 created:=public.pos118_create_order_v1(p_session,p_request,p_type,p_table,p_lines,p_discount_satang,p_expected_total_satang);
 oid:=(created->>'order_id')::uuid; event:='pos118:'||oid::text||':new';
 select count(*) into line_count from public.order_items i where i.order_id=oid and i.tenant_id=t and i.branch_id=b;
 if line_count=0 or line_count<>jsonb_array_length(p_lines) then raise exception 'POS118_KITCHEN_LINE_MISMATCH'; end if;
 if (created->>'duplicate_request')::boolean then
    select count(*) into n from app.pos118_kitchen_line_v1 x where x.order_id=oid and x.tenant_id=t and x.branch_id=b;
    if n<>line_count then raise exception 'POS118_KITCHEN_RETRY_UNCONFIRMED'; end if;
    return created||jsonb_build_object('kitchen_status','check_existing');
 end if;
 insert into app.pos118_kitchen_event_permits_v1 values(txid_current(),oid,'new');
 perform * from app.enqueue_kitchen_order(t,b,oid,event,'new',null);
 -- Validate header identity and every line before snapshotting. Existing canonical
 -- routing may return zero/partial tickets, which must roll back this order.
 if exists(select 1 from public.kitchen_tickets k where k.tenant_id=t and k.branch_id=b and k.order_id=oid
     and (k.event_key<>event or k.event_type<>'new' or k.status<>'queued'))
 then raise exception 'POS118_KITCHEN_EVENT_MISMATCH'; end if;
 select count(*) into n from public.kitchen_ticket_items k
 join public.kitchen_tickets h on h.id=k.kitchen_ticket_id and h.tenant_id=k.tenant_id and h.branch_id=k.branch_id
 where h.tenant_id=t and h.branch_id=b and h.order_id=oid and h.event_key=event;
 if n<>line_count then raise exception 'POS118_KITCHEN_ROUTE_REQUIRED'; end if;
 insert into app.pos118_kitchen_line_v1(tenant_id,branch_id,order_id,order_item_id,original_ticket_id,zone_id,queue_no,round_no,
   product_id,product_name,category_name,quantity,notes)
 select t,b,oid,i.id,h.id,h.zone_id,h.queue_no,h.round_no,k.product_id,k.product_name,k.category_name,k.quantity,k.notes
 from public.order_items i join public.kitchen_ticket_items k
   on k.order_item_id=i.id and k.tenant_id=i.tenant_id and k.branch_id=i.branch_id
 join public.kitchen_tickets h on h.id=k.kitchen_ticket_id and h.tenant_id=k.tenant_id and h.branch_id=k.branch_id
 where i.order_id=oid and i.tenant_id=t and i.branch_id=b and h.order_id=oid and h.event_key=event
   and k.action='new' and k.product_id=i.product_id and k.quantity=i.quantity and k.notes is not distinct from i.notes
   and k.product_name=i.name and k.status='queued';
 get diagnostics n=row_count;
 if n<>line_count or exists(select 1 from public.kitchen_tickets h where h.tenant_id=t and h.branch_id=b
    and h.order_id=oid and h.event_key=event and not exists(select 1 from app.pos118_kitchen_line_v1 x
      where x.order_id=oid and x.tenant_id=t and x.branch_id=b and x.original_ticket_id=h.id))
 then raise exception 'POS118_KITCHEN_LINE_MISMATCH'; end if;
 delete from app.pos118_kitchen_event_permits_v1 p where p.tx_id=txid_current() and p.order_id=oid and p.event_type='new';
 return created||jsonb_build_object('kitchen_status','tickets_created');
end;
$fn$;
revoke all on function public.pos118_create_kitchen_order_v1(uuid,uuid,text,uuid,jsonb,bigint,bigint)
 from public,anon,authenticated,service_role;
grant execute on function public.pos118_create_kitchen_order_v1(uuid,uuid,text,uuid,jsonb,bigint,bigint) to service_role;

-- Recovery-only lookup, never creates new rows when the dine-in flag is off.
-- A concurrent in-flight create may not yet be visible: caller must retain its
-- immutable pending request and retry lookup, never infer rollback from absence.
create function public.pos118_recover_kitchen_create_v1(p_session uuid,p_request uuid,p_table uuid,
 p_lines jsonb,p_discount_satang bigint,p_expected_total_satang bigint)
returns jsonb language plpgsql stable security invoker set search_path=pg_catalog,public,app as $fn$
declare e record; o record; payload jsonb; n bigint;
begin
 if current_user<>'service_role' or p_session is null or p_request is null or p_table is null
    or p_discount_satang is null or p_discount_satang<0 or p_expected_total_satang is null
    or p_expected_total_satang not between 1 and 999999999999
    or jsonb_typeof(p_lines) is distinct from 'array'
 then raise exception 'POS118_KITCHEN_RECOVERY_SCOPE_DENIED' using errcode='42501'; end if;
 if jsonb_array_length(p_lines) not between 1 and 100 or pg_column_size(p_lines)>131072
 then raise exception 'POS118_KITCHEN_RECOVERY_INVALID'; end if;
 select * into e from app.pos118_order_session_scope_v1(p_session,false);
 if not found then raise exception 'POS118_KITCHEN_RECOVERY_SCOPE_DENIED' using errcode='42501'; end if;
 select x.id,x.status,x.pos_session_id,x.shift_id,x.device_code,x.table_id,x.order_type,x.metadata,x.total_amount
   into o from public.orders x where x.tenant_id=e.tenant_id and x.branch_id=e.branch_id
    and x.request_id='pos118-v1:'||p_request::text;
 if not found then raise exception 'POS118_KITCHEN_RECOVERY_NOT_FOUND'; end if;
 payload:=jsonb_build_object('order_type','dine_in','table_id',p_table,'lines',p_lines,
    'discount_satang',p_discount_satang,'expected_total_satang',p_expected_total_satang);
 if o.pos_session_id is distinct from p_session or o.shift_id is distinct from e.shift_id
   or o.device_code is distinct from 'POS-118' or o.table_id is distinct from p_table
   or o.order_type is distinct from 'dine_in' or not (o.metadata ? 'pos118_table_session_v1')
   or o.metadata->'pos118_order_v1' is distinct from payload
   or round(o.total_amount*100)::bigint is distinct from p_expected_total_satang
 then raise exception 'POS118_ORDER_RETRY_CONFLICT'; end if;
 select count(*) into n from app.pos118_kitchen_line_v1 x where x.tenant_id=e.tenant_id and x.branch_id=e.branch_id and x.order_id=o.id;
 if n<>jsonb_array_length(p_lines) then raise exception 'POS118_KITCHEN_RETRY_UNCONFIRMED'; end if;
 return jsonb_build_object('order_id',o.id,'status',o.status,'total_satang',p_expected_total_satang,
   'duplicate_request',true,'kitchen_status','check_existing');
end;
$fn$;
revoke all on function public.pos118_recover_kitchen_create_v1(uuid,uuid,uuid,jsonb,bigint,bigint)
 from public,anon,authenticated,service_role;
grant execute on function public.pos118_recover_kitchen_create_v1(uuid,uuid,uuid,jsonb,bigint,bigint) to service_role;

-- Called only by the existing order-cancel trigger. No ghost cancellation
-- for a never-dispatched order. Full cancellation follows immutable original
-- zone/quantity/name/notes, not the latest product/category routing rules.
create function app.pos118_cancel_kitchen_v1(p_order uuid) returns void
language plpgsql security invoker set search_path=pg_catalog,public,app as $fn$
declare o record; z record; ticket uuid; n bigint; line_count bigint;
begin
 select * into o from public.orders x where x.id=p_order and x.tenant_id='81c69db0-930a-4312-9319-80fcf61b4449'
  and x.branch_id='98845064-c288-42ad-bf7c-80185e40c90b' and x.device_code='POS-118'
  and x.metadata ? 'pos118_order_v1' and x.status='cancelled';
 if not found or not exists(select 1 from app.pos118_lifecycle_permits_v1 p where p.tx_id=txid_current()
   and p.order_id=p_order and p.action='void') then raise exception 'POS118_KITCHEN_CANCEL_SCOPE_DENIED'; end if;
 select count(*) into n from app.pos118_kitchen_line_v1 x where x.order_id=o.id and x.tenant_id=o.tenant_id and x.branch_id=o.branch_id;
 if n=0 then
   if exists(select 1 from public.kitchen_tickets h where h.order_id=o.id and h.tenant_id=o.tenant_id and h.branch_id=o.branch_id)
   then raise exception 'POS118_KITCHEN_HISTORY_UNCONFIRMED'; end if;
   return;
 end if;
 select count(*) into line_count from public.order_items i where i.order_id=o.id and i.tenant_id=o.tenant_id and i.branch_id=o.branch_id;
 if n<>line_count or exists(select 1 from public.kitchen_tickets h where h.order_id=o.id and h.tenant_id=o.tenant_id
     and h.branch_id=o.branch_id and (h.event_type<>'new' or h.event_key<>'pos118:'||o.id::text||':new'))
 then raise exception 'POS118_KITCHEN_HISTORY_UNCONFIRMED'; end if;
 insert into app.pos118_kitchen_event_permits_v1 values(txid_current(),o.id,'cancel');
 for z in select x.zone_id,x.queue_no,x.round_no,x.original_ticket_id from app.pos118_kitchen_line_v1 x
   where x.order_id=o.id and x.tenant_id=o.tenant_id and x.branch_id=o.branch_id
   group by x.zone_id,x.queue_no,x.round_no,x.original_ticket_id order by x.zone_id
 loop
   insert into public.kitchen_tickets(tenant_id,branch_id,order_id,zone_id,event_key,event_type,status,
     queue_no,round_no,order_no,order_type,table_id,customer_name,order_notes,metadata)
   values(o.tenant_id,o.branch_id,o.id,z.zone_id,'pos118:'||o.id::text||':cancel','cancel','cancelled',
     z.queue_no,z.round_no,o.order_no,o.order_type::text,o.table_id,o.customer_name,o.notes,
     jsonb_build_object('source','pos118_cancel_kitchen_v1','original_ticket_id',z.original_ticket_id))
   returning id into ticket;
   insert into public.kitchen_ticket_items(tenant_id,branch_id,kitchen_ticket_id,order_item_id,product_id,
     action,product_name,category_name,quantity,notes,metadata)
   select x.tenant_id,x.branch_id,ticket,x.order_item_id,x.product_id,'cancel',x.product_name,x.category_name,x.quantity,x.notes,
     jsonb_build_object('source','pos118_cancel_kitchen_v1','original_ticket_id',x.original_ticket_id)
   from app.pos118_kitchen_line_v1 x where x.order_id=o.id and x.tenant_id=o.tenant_id and x.branch_id=o.branch_id
    and x.original_ticket_id=z.original_ticket_id order by x.order_item_id;
 end loop;
 delete from app.pos118_kitchen_event_permits_v1 p where p.tx_id=txid_current() and p.order_id=o.id and p.event_type='cancel';
end;
$fn$;
revoke all on function app.pos118_cancel_kitchen_v1(uuid) from public,anon,authenticated,service_role;

-- The existing takeaway replace adapter voids/recreates but cannot dispatch
-- kitchen deltas yet. Reject the final replacement row, rolling back all of
-- its earlier stock/cancel/new-order effects. Only the private candidate table.
create function app.pos118_guard_kitchen_replacement_v1() returns trigger
language plpgsql security definer set search_path=pg_catalog,public,app as $fn$
begin
 if exists(select 1 from app.pos118_kitchen_line_v1 x where x.order_id=new.original_order_id
    and x.tenant_id=new.tenant_id and x.branch_id=new.branch_id)
 then raise exception 'POS118_KITCHEN_REVISION_REQUIRED'; end if;
 return new;
end;
$fn$;
revoke all on function app.pos118_guard_kitchen_replacement_v1() from public,anon,authenticated,service_role;
create trigger trg_pos118_guard_kitchen_replacement_v1 before insert on app.pos118_takeaway_replacements_v1
for each row execute function app.pos118_guard_kitchen_replacement_v1();

-- Candidate dine-in only: the existing terminal trigger cancels pending KDS
-- and print work on settlement. Until a reviewed early-payment policy exists,
-- do not settle a kitchen-backed dine-in order with unfinished/missing lines.
-- Ordinary POS and takeaway tenders are untouched.
create function app.pos118_guard_unfinished_dine_in_v1() returns trigger
language plpgsql security definer set search_path=pg_catalog,public,app as $fn$
begin
 if old.tenant_id='81c69db0-930a-4312-9319-80fcf61b4449'
   and old.branch_id='98845064-c288-42ad-bf7c-80185e40c90b'
   and old.device_code='POS-118' and old.metadata ? 'pos118_order_v1'
   and old.order_type='dine_in' and new.status='completed' and old.status<>'completed'
   and exists(select 1 from app.pos118_kitchen_line_v1 x where x.tenant_id=old.tenant_id and x.branch_id=old.branch_id
     and x.order_id=old.id and not exists(select 1 from public.kitchen_ticket_items k
       where k.tenant_id=x.tenant_id and k.branch_id=x.branch_id and k.kitchen_ticket_id=x.original_ticket_id
        and k.order_item_id=x.order_item_id and k.action='new' and k.status='ready' and k.quantity=x.quantity))
 then raise exception 'POS118_KITCHEN_NOT_READY'; end if;
 return new;
end;
$fn$;
revoke all on function app.pos118_guard_unfinished_dine_in_v1() from public,anon,authenticated,service_role;
create trigger trg_pos118_guard_unfinished_dine_in_v1 before update of status on public.orders
for each row execute function app.pos118_guard_unfinished_dine_in_v1();

-- Preserve the ordinary cancellation path byte-for-byte outside the scoped
-- branch inserted into the existing trigger. Abort on any baseline drift.
do $install$
declare original text; patched text; anchor text:=E'    perform *\n    from app.enqueue_kitchen_order(\n';
begin
 original:=pg_get_functiondef('app.route_cancelled_order_to_kitchen()'::regprocedure);
 if md5(original)<>'37d0568b6cd3cce7b32aa8565e40f86a'
   or length(original)-length(replace(original,anchor,''))<>length(anchor)
 then raise exception 'POS118_KITCHEN_CANCEL_TRIGGER_BASELINE_DRIFT'; end if;
 patched:=replace(original,anchor,$insert$
    if new.tenant_id='81c69db0-930a-4312-9319-80fcf61b4449'
       and new.branch_id='98845064-c288-42ad-bf7c-80185e40c90b'
       and new.device_code='POS-118' and new.metadata ? 'pos118_order_v1' then
      perform app.pos118_cancel_kitchen_v1(new.id);
      return new;
    end if;
$insert$||anchor);
 execute patched;
end;
$install$;
commit;
