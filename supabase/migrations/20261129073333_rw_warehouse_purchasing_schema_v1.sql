-- Dormant RW schema only: no seed, no writer RPC, no customer activation.
begin;
set local lock_timeout='3s';
create table public.rw_warehouses (
  tenant_id uuid not null references public.tenants(id), id uuid not null default gen_random_uuid(),
  code text not null check (length(btrim(code)) between 1 and 40),
  name text not null check (length(btrim(name)) between 1 and 120),
  active boolean not null default true, primary key(tenant_id,id), unique(tenant_id,code)
);
create table public.rw_warehouse_balances (
  tenant_id uuid not null, warehouse_id uuid not null, sku text not null check (length(btrim(sku)) between 1 and 40),
  quantity bigint not null default 0 check(quantity>=0),
  carrying_minor bigint not null default 0 check(carrying_minor>=0 and (quantity>0 or carrying_minor=0)),
  primary key(tenant_id,warehouse_id,sku),
  foreign key(tenant_id,warehouse_id) references public.rw_warehouses(tenant_id,id)
);
create table public.rw_warehouse_transfers (
  tenant_id uuid not null, id uuid not null default gen_random_uuid(), warehouse_id uuid not null,
  destination_branch_id uuid not null references public.branches(id),
  status text not null default 'draft' check(status in ('draft','approved','in_transit','partially_received','received','cancelled')),
  created_by uuid not null, created_at timestamptz not null default now(),
  approved_by uuid, approved_at timestamptz,
  primary key(tenant_id,id), unique(tenant_id,id,warehouse_id),
  foreign key(tenant_id,warehouse_id) references public.rw_warehouses(tenant_id,id)
);
create table public.rw_warehouse_transfer_lines (
  tenant_id uuid not null, transfer_id uuid not null, warehouse_id uuid not null, sku text not null,
  destination_product_id uuid not null references public.products(id),
  destination_ingredient_id uuid not null references public.ingredients(id),
  quantity bigint not null check(quantity>0),
  received bigint not null default 0 check(received>=0 and received<=quantity),
  dispatched_minor bigint not null default 0 check(dispatched_minor>=0),
  received_minor bigint not null default 0 check(received_minor>=0 and received_minor<=dispatched_minor),
  primary key(tenant_id,transfer_id,sku),
  unique(tenant_id,transfer_id,destination_ingredient_id),
  check(received<>quantity or received_minor=dispatched_minor),
  foreign key(tenant_id,transfer_id,warehouse_id) references public.rw_warehouse_transfers(tenant_id,id,warehouse_id),
  foreign key(tenant_id,warehouse_id,sku) references public.rw_warehouse_balances(tenant_id,warehouse_id,sku)
);
create table public.rw_warehouse_commands (
  tenant_id uuid not null references public.tenants(id), request_id uuid not null, actor_id uuid not null,
  payload jsonb not null, result jsonb not null, created_at timestamptz not null default now(),
  primary key(tenant_id,request_id)
);
create table public.rw_warehouse_ledger (
  tenant_id uuid not null, id uuid not null default gen_random_uuid(), request_id uuid not null,
  warehouse_id uuid not null, sku text not null, transfer_id uuid,
  event text not null check(event in ('warehouse_receipt','dispatch','branch_receipt')),
  warehouse_delta bigint not null, transit_delta bigint not null, branch_delta bigint not null,
  warehouse_value_delta bigint not null, transit_value_delta bigint not null, branch_value_delta bigint not null,
  created_at timestamptz not null default now(),
  primary key(tenant_id,id), unique(tenant_id,request_id,sku,event),
  foreign key(tenant_id,request_id) references public.rw_warehouse_commands(tenant_id,request_id),
  foreign key(tenant_id,warehouse_id,sku) references public.rw_warehouse_balances(tenant_id,warehouse_id,sku),
  foreign key(tenant_id,transfer_id,warehouse_id) references public.rw_warehouse_transfers(tenant_id,id,warehouse_id),
  check (
    (event='warehouse_receipt' and transfer_id is null and warehouse_delta>0 and transit_delta=0 and branch_delta=0
      and warehouse_value_delta>=0 and transit_value_delta=0 and branch_value_delta=0)
    or (event='dispatch' and transfer_id is not null and warehouse_delta<0 and transit_delta=-warehouse_delta and branch_delta=0
      and warehouse_value_delta<=0 and transit_value_delta=-warehouse_value_delta and branch_value_delta=0)
    or (event='branch_receipt' and transfer_id is not null and warehouse_delta=0 and transit_delta<0 and branch_delta=-transit_delta
      and warehouse_value_delta=0 and transit_value_delta<=0 and branch_value_delta=-transit_value_delta)
  )
);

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

create table public.rw_suppliers (
 tenant_id uuid not null references public.tenants(id), id uuid not null,
 code text not null check(code=btrim(code) and length(code) between 1 and 40),
 name text not null check(name=btrim(name) and length(name) between 1 and 200),
 active boolean not null default true, created_by uuid not null,
 created_at timestamptz not null default now(),
 primary key(tenant_id,id), unique(tenant_id,code)
);
create table public.rw_purchase_orders (
 tenant_id uuid not null references public.tenants(id), id uuid not null,
 order_no text not null check(order_no=btrim(order_no) and length(order_no) between 1 and 90),
 supplier_id uuid not null, supplier_name text not null,
 branch_id uuid not null references public.branches(id), warehouse_id uuid not null,
 currency text not null check(currency='THB'), status text not null default 'draft'
 check(status in ('draft','approved')),
 net_minor bigint not null check(net_minor between 1 and 99999999999999),
 request_snapshot jsonb not null, prepared_by uuid not null,
 approved_by uuid, approved_at timestamptz, created_at timestamptz not null default now(),
 primary key(tenant_id,id), unique(tenant_id,order_no), unique(tenant_id,id,warehouse_id),
 foreign key(tenant_id,supplier_id) references public.rw_suppliers(tenant_id,id),
 foreign key(tenant_id,warehouse_id) references public.rw_warehouses(tenant_id,id),
 check((status='draft' and approved_by is null and approved_at is null)
 or (status='approved' and approved_by is not null and approved_at is not null and approved_by<>prepared_by))
);
create table public.rw_purchase_order_lines (
 tenant_id uuid not null, id uuid not null default gen_random_uuid(),
 order_id uuid not null, warehouse_id uuid not null, line_no integer not null check(line_no between 1 and 100),
 sku text not null, quantity bigint not null check(quantity between 1 and 99999999999999),
 unit_net_minor bigint not null check(unit_net_minor between 1 and 99999999999999),
 net_minor bigint not null check(net_minor between 1 and 99999999999999 and net_minor::numeric=quantity::numeric*unit_net_minor),
 primary key(tenant_id,id), unique(tenant_id,order_id,line_no), unique(tenant_id,order_id,sku),
 foreign key(tenant_id,order_id,warehouse_id) references public.rw_purchase_orders(tenant_id,id,warehouse_id),
 foreign key(tenant_id,warehouse_id,sku) references public.rw_warehouse_balances(tenant_id,warehouse_id,sku)
);

create table public.rw_supplier_invoices (
 tenant_id uuid not null, id uuid not null, branch_id uuid not null references public.branches(id),
 order_id uuid not null, supplier_id uuid not null, invoice_no text not null check(length(invoice_no) between 1 and 90 and invoice_no=btrim(invoice_no)),
 invoice_date date not null, due_date date not null check(due_date>=invoice_date),
 evidence_ref text not null check(length(evidence_ref) between 8 and 120 and evidence_ref=btrim(evidence_ref)),
 terms text not null check(terms in ('cash','credit')),
 currency text not null check(currency='THB'),
 net_minor bigint not null check(net_minor between 1 and 99999999999999),
 tax_minor bigint not null default 0 check(tax_minor=0),
 status text not null default 'matched_pending_finance' check(status='matched_pending_finance'),
 prepared_by uuid not null, request_snapshot jsonb not null, created_at timestamptz not null default now(),
 primary key(tenant_id,id), unique(tenant_id,supplier_id,invoice_no),
 foreign key(tenant_id,order_id) references public.rw_purchase_orders(tenant_id,id),
 foreign key(tenant_id,supplier_id) references public.rw_suppliers(tenant_id,id),
 check(terms<>'cash' or due_date=invoice_date)
);
create table public.rw_supplier_invoice_receipts (
 tenant_id uuid not null, invoice_id uuid not null, receipt_request_id uuid not null,
 quantity bigint not null check(quantity>0), net_minor bigint not null check(net_minor>=0),
 primary key(tenant_id,receipt_request_id),
 foreign key(tenant_id,invoice_id) references public.rw_supplier_invoices(tenant_id,id),
 foreign key(tenant_id,receipt_request_id) references public.rw_purchase_receipt_events(tenant_id,request_id)
);
create table public.rw_ap_payment_proposals (
 tenant_id uuid not null, id uuid not null, invoice_id uuid not null, amount_minor bigint not null check(amount_minor between 1 and 99999999999999),
 method text not null check(method in ('cash','bank_transfer')),
 evidence_ref text not null check(length(evidence_ref) between 8 and 120 and evidence_ref=btrim(evidence_ref)),
 status text not null default 'pending_finance' check(status='pending_finance'),
 prepared_by uuid not null, created_at timestamptz not null default now(),
 primary key(tenant_id,id), unique(tenant_id,method,evidence_ref),
 foreign key(tenant_id,invoice_id) references public.rw_supplier_invoices(tenant_id,id)
);

-- Explicitly deny all direct writes including service_role. A later reviewed
-- migration must grant only the required writer privileges.
alter table public.rw_warehouses enable row level security;
revoke all on public.rw_warehouses from public,anon,authenticated,service_role;
grant select on public.rw_warehouses to service_role;
alter table public.rw_warehouse_balances enable row level security;
revoke all on public.rw_warehouse_balances from public,anon,authenticated,service_role;
grant select on public.rw_warehouse_balances to service_role;
alter table public.rw_warehouse_transfers enable row level security;
revoke all on public.rw_warehouse_transfers from public,anon,authenticated,service_role;
grant select on public.rw_warehouse_transfers to service_role;
alter table public.rw_warehouse_transfer_lines enable row level security;
revoke all on public.rw_warehouse_transfer_lines from public,anon,authenticated,service_role;
grant select on public.rw_warehouse_transfer_lines to service_role;
alter table public.rw_warehouse_commands enable row level security;
revoke all on public.rw_warehouse_commands from public,anon,authenticated,service_role;
grant select on public.rw_warehouse_commands to service_role;
alter table public.rw_warehouse_ledger enable row level security;
revoke all on public.rw_warehouse_ledger from public,anon,authenticated,service_role;
grant select on public.rw_warehouse_ledger to service_role;
alter table public.rw_verified_purchase_lines enable row level security;
revoke all on public.rw_verified_purchase_lines from public,anon,authenticated,service_role;
grant select on public.rw_verified_purchase_lines to service_role;
alter table public.rw_purchase_receipt_events enable row level security;
revoke all on public.rw_purchase_receipt_events from public,anon,authenticated,service_role;
grant select on public.rw_purchase_receipt_events to service_role;
alter table public.rw_suppliers enable row level security;
revoke all on public.rw_suppliers from public,anon,authenticated,service_role;
grant select on public.rw_suppliers to service_role;
alter table public.rw_purchase_orders enable row level security;
revoke all on public.rw_purchase_orders from public,anon,authenticated,service_role;
grant select on public.rw_purchase_orders to service_role;
alter table public.rw_purchase_order_lines enable row level security;
revoke all on public.rw_purchase_order_lines from public,anon,authenticated,service_role;
grant select on public.rw_purchase_order_lines to service_role;
alter table public.rw_supplier_invoices enable row level security;
revoke all on public.rw_supplier_invoices from public,anon,authenticated,service_role;
grant select on public.rw_supplier_invoices to service_role;
alter table public.rw_supplier_invoice_receipts enable row level security;
revoke all on public.rw_supplier_invoice_receipts from public,anon,authenticated,service_role;
grant select on public.rw_supplier_invoice_receipts to service_role;
alter table public.rw_ap_payment_proposals enable row level security;
revoke all on public.rw_ap_payment_proposals from public,anon,authenticated,service_role;
grant select on public.rw_ap_payment_proposals to service_role;
commit;
