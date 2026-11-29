-- Development candidate: trusted procurement line snapshot, not a production migration.
-- Source approval/PO integration and GL posting remain separate release gates.
begin;
create table public.rw_verified_purchase_lines (
 tenant_id uuid not null references public.tenants(id),
 id uuid not null default gen_random_uuid(),
 source_document text not null check(length(btrim(source_document)) between 1 and 120 and source_document=btrim(source_document)),
 source_line integer not null check(source_line>0),
 warehouse_id uuid not null,
 sku text not null,
 currency text not null check(currency='THB'),
 ordered_quantity bigint not null check(ordered_quantity between 1 and 99999999999999),
 net_cost_minor bigint not null check(net_cost_minor between 1 and 99999999999999),
 received_quantity bigint not null default 0 check(received_quantity>=0 and received_quantity<=ordered_quantity),
 received_cost_minor bigint not null default 0 check(received_cost_minor>=0 and received_cost_minor<=net_cost_minor),
 verified_by uuid not null, verified_at timestamptz not null default now(),
 primary key(tenant_id,id), unique(tenant_id,source_document,source_line),
 foreign key(tenant_id,warehouse_id,sku) references public.rw_warehouse_balances(tenant_id,warehouse_id,sku),
 check(received_quantity<>ordered_quantity or received_cost_minor=net_cost_minor),
 check(received_quantity<>0 or received_cost_minor=0)
);
create table public.rw_purchase_receipt_events (
 tenant_id uuid not null, request_id uuid not null, purchase_line_id uuid not null,
 actor_id uuid not null, quantity bigint not null check(quantity>0), cost_minor bigint not null check(cost_minor>=0),
 response jsonb not null, created_at timestamptz not null default now(),
 primary key(tenant_id,request_id),
 foreign key(tenant_id,purchase_line_id) references public.rw_verified_purchase_lines(tenant_id,id),
 foreign key(tenant_id,request_id) references public.rw_warehouse_commands(tenant_id,request_id)
);
alter table public.rw_verified_purchase_lines enable row level security;
alter table public.rw_purchase_receipt_events enable row level security;
revoke all on public.rw_verified_purchase_lines,public.rw_purchase_receipt_events from public,anon,authenticated,service_role;
grant select,insert on public.rw_verified_purchase_lines to service_role;
grant update(received_quantity,received_cost_minor) on public.rw_verified_purchase_lines to service_role;
grant select,insert on public.rw_purchase_receipt_events to service_role;

create function public.rw_receive_verified_purchase_candidate(
 p_tenant uuid,p_line uuid,p_actor uuid,p_request uuid,p_quantity bigint
) returns jsonb language plpgsql security invoker set search_path=pg_catalog,public as $$
declare
 line public.rw_verified_purchase_lines%rowtype;
 previous public.rw_purchase_receipt_events%rowtype;
 cost bigint; next_quantity bigint; next_cost bigint; inventory jsonb; response jsonb;
 source_key text;
begin
 if p_tenant is null or p_line is null or p_actor is null or p_request is null
 or p_quantity is null or p_quantity not between 1 and 99999999999999 then raise exception 'INVALID_PURCHASE_RECEIPT'; end if;
 if not exists(select 1 from public.user_branch_roles where tenant_id=p_tenant and user_id=p_actor and role='owner')
 then raise exception 'FORBIDDEN_WAREHOUSE'; end if;
 if (select count(*) from public.tenant_subscription_contracts c where c.tenant_id=p_tenant
   and c.status in ('active','trial') and (c.ended_at is null or c.ended_at>now()))<>1
 or not exists(select 1 from public.tenant_subscription_contracts c join public.subscription_packages p on p.id=c.package_id
   where c.tenant_id=p_tenant and c.status in ('active','trial') and (c.ended_at is null or c.ended_at>now())
   and lower(trim(p.code))='custom' and c.currency='THB' and c.metadata->'sales_modes'->'retail_wholesale'='true'::jsonb
   and not exists(select 1 from unnest(array['takeaway','home','dine_in','buffet_table','delivery','optical_retail','recycling']) k
       where c.metadata->'sales_modes'->k='true'::jsonb))
 then raise exception 'RW_THB_REQUIRED'; end if;
 -- Same lock as the underlying warehouse command, before locking a purchase line.
 perform pg_advisory_xact_lock(hashtextextended(p_tenant::text||':'||p_request::text,0));
 select * into previous from public.rw_purchase_receipt_events where tenant_id=p_tenant and request_id=p_request;
 if found then
   if previous.actor_id<>p_actor or previous.purchase_line_id<>p_line or previous.quantity<>p_quantity
   then raise exception 'REQUEST_CONFLICT'; end if;
   return previous.response;
 end if;
 if exists(select 1 from public.rw_warehouse_commands where tenant_id=p_tenant and request_id=p_request)
 then raise exception 'REQUEST_CONFLICT'; end if;
 select * into line from public.rw_verified_purchase_lines where tenant_id=p_tenant and id=p_line for update;
 if not found then raise exception 'PURCHASE_LINE_NOT_FOUND'; end if;
 if p_quantity>line.ordered_quantity-line.received_quantity then raise exception 'PURCHASE_OVER_RECEIPT'; end if;
 next_quantity:=line.received_quantity+p_quantity;
 -- Cumulative allocation: partial rounding never exceeds the original line amount;
 -- final receipt consumes the exact remainder, independent of split sizes.
 next_cost:=round(line.net_cost_minor::numeric*next_quantity/line.ordered_quantity)::bigint;
 cost:=next_cost-line.received_cost_minor;
 if cost<0 then raise exception 'PURCHASE_COST_INCONSISTENT'; end if;
 source_key:='verified-purchase-line:'||p_line::text;
 inventory:=public.rw_inbound_candidate(p_tenant,line.warehouse_id,p_actor,p_request,line.sku,p_quantity,cost,source_key);
 update public.rw_verified_purchase_lines set received_quantity=next_quantity,received_cost_minor=next_cost
 where tenant_id=p_tenant and id=p_line;
 response:=jsonb_build_object('purchase_line_id',p_line,'received_quantity',next_quantity,
  'remaining_quantity',line.ordered_quantity-next_quantity,'receipt_cost_minor',cost,
  'received_cost_minor',next_cost,'remaining_cost_minor',line.net_cost_minor-next_cost,'inventory',inventory);
 insert into public.rw_purchase_receipt_events(tenant_id,request_id,purchase_line_id,actor_id,quantity,cost_minor,response)
 values(p_tenant,p_request,p_line,p_actor,p_quantity,cost,response);
 return response;
end $$;
revoke all on function public.rw_receive_verified_purchase_candidate(uuid,uuid,uuid,uuid,bigint) from public,anon,authenticated;
grant execute on function public.rw_receive_verified_purchase_candidate(uuid,uuid,uuid,uuid,bigint) to service_role;
commit;
