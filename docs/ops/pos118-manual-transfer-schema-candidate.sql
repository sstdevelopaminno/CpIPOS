-- REVIEW / DISPOSABLE PG17 ONLY. Explicit manual transfer after direct food
-- confirmation. No provider API, slip OCR, fabricated confirmation or cash.
-- Requires modified candidate lifecycle permit with transfer/reference support.
begin;
create table app.pos118_manual_transfer_confirmations_v1(
 order_id uuid primary key references app.pos118_direct_food_confirmation_v1(order_id),
 tenant_id uuid not null check(tenant_id='81c69db0-930a-4312-9319-80fcf61b4449'::uuid),
 branch_id uuid not null check(branch_id='98845064-c288-42ad-bf7c-80185e40c90b'::uuid),
 session_id uuid not null,shift_id uuid not null,actor_id uuid not null,
 request_id uuid not null unique,reference_no text not null check(reference_no ~ '^[A-Z0-9]{4,100}$'),
 amount_satang bigint not null check(amount_satang between 1 and 999999999999),
 confirmed_received boolean not null check(confirmed_received),
 confirmed_at timestamptz not null default statement_timestamp(),
 unique(tenant_id,branch_id,reference_no)
);
alter table app.pos118_manual_transfer_confirmations_v1 enable row level security;
revoke all on app.pos118_manual_transfer_confirmations_v1 from public,anon,authenticated,service_role;
grant select,insert on app.pos118_manual_transfer_confirmations_v1 to service_role;

-- A transfer receipt is separate from the previous cash-only refund/receipt
-- contract; do not invent cash tender/change or relax the cash refund checks.
create function app.pos118_paid_transfer_receipt_v1(p_order uuid) returns jsonb
language plpgsql stable security invoker set search_path=pg_catalog,public,app as $fn$
declare o record; a record; p record; lines jsonb; line_count bigint; line_sum numeric; valid_lines boolean;
begin
 if current_user<>'service_role' then raise exception 'POS118_TRANSFER_SCOPE_DENIED'; end if;
 select * into o from public.orders x where x.id=p_order
  and x.tenant_id='81c69db0-930a-4312-9319-80fcf61b4449'::uuid and x.branch_id='98845064-c288-42ad-bf7c-80185e40c90b'::uuid
  and x.device_code='POS-118' and x.metadata ? 'pos118_order_v1' and x.status='completed';
 if not found then raise exception 'POS118_TRANSFER_RECEIPT_INVALID'; end if;
 select * into a from app.pos118_manual_transfer_confirmations_v1 x where x.order_id=o.id
  and x.tenant_id=o.tenant_id and x.branch_id=o.branch_id and x.shift_id=o.shift_id and x.session_id=o.pos_session_id;
 if not found then raise exception 'POS118_TRANSFER_RECEIPT_INVALID'; end if;
 select x.* into p from public.payments x where x.order_id=o.id and x.tenant_id=o.tenant_id and x.branch_id=o.branch_id;
 if not found or (select count(*) from public.payments x where x.order_id=o.id and x.tenant_id=o.tenant_id and x.branch_id=o.branch_id)<>1
  or p.method::text is distinct from 'bank_transfer' or p.status::text is distinct from 'paid'
  or p.reference_no is distinct from a.reference_no or p.received_by is distinct from a.actor_id
  or p.request_group_id is distinct from 'pos118-transfer:'||a.request_id::text
  or p.amount*100 is distinct from a.amount_satang::numeric or o.paid_total is distinct from p.amount
  or o.grand_total is distinct from p.amount or o.total_amount is distinct from o.grand_total
  or coalesce(o.cash_received,0)<>0 or coalesce(o.change_amount,0)<>0
  or o.payment_completed_at is null or o.payment_completed_by is distinct from a.actor_id
 then raise exception 'POS118_TRANSFER_RECEIPT_INVALID'; end if;
 select count(*),sum(i.line_total),coalesce(bool_and(coalesce(
  i.product_id::text=i.metadata->'pos118_line_v1'->>'product_id' and i.quantity=(i.metadata->'pos118_line_v1'->>'quantity')::numeric
  and i.unit_price*100=(i.metadata->'pos118_line_v1'->>'unit_satang')::numeric
  and i.line_total*100=(i.metadata->'pos118_line_v1'->>'line_total_satang')::numeric
  and i.line_total=i.quantity*i.unit_price and i.name is not null and i.quantity>0 and i.metadata ? 'pos118_line_v1',false)),false),
  jsonb_agg(jsonb_build_object('item_id',i.id,'name',i.name,'quantity',i.quantity,'unit_satang',i.unit_price*100,
    'line_total_satang',i.line_total*100,'notes',i.notes,'choices',i.metadata->'pos118_line_v1'->'choices') order by i.id)
 into line_count,line_sum,valid_lines,lines from public.order_items i
 where i.order_id=o.id and i.tenant_id=o.tenant_id and i.branch_id=o.branch_id;
 if line_count=0 or line_count is distinct from jsonb_array_length(o.metadata->'pos118_order_v1'->'lines')::bigint
  or not valid_lines or line_sum is distinct from o.subtotal or o.grand_total is distinct from o.subtotal-o.discount_amount-o.gp_amount+o.tax_total
 then raise exception 'POS118_TRANSFER_RECEIPT_INVALID'; end if;
 return jsonb_build_object('order_id',o.id,'order_no',o.order_no,'order_type',o.order_type,'paid_at_iso',o.payment_completed_at,
  'lines',lines,'subtotal_satang',o.subtotal*100,'discount_satang',o.discount_amount*100,'tax_satang',o.tax_total*100,
  'total_satang',a.amount_satang,'paid_satang',a.amount_satang,'method','bank_transfer','reference_no',a.reference_no,
  'manual_confirmed',true,'cash_received_satang',0,'change_satang',0);
end;
$fn$;
revoke all on function app.pos118_paid_transfer_receipt_v1(uuid) from public,anon,authenticated,service_role;
grant execute on function app.pos118_paid_transfer_receipt_v1(uuid) to service_role;

create function public.pos118_confirm_manual_transfer_v1(p_session uuid,p_order uuid,p_request uuid,
 p_expected_satang bigint,p_received_satang bigint,p_reference_no text,p_confirmed_received boolean)
returns jsonb language plpgsql volatile security invoker set search_path=pg_catalog,public,app set lock_timeout='5s' as $fn$
declare e record; o record; prior record; v record; expected bigint; normalized text; receipt jsonb;
begin
 if current_user<>'service_role' or p_order is null or p_request is null or p_confirmed_received is distinct from true
  or p_expected_satang is null or p_expected_satang not between 1 and 999999999999
  or p_received_satang is distinct from p_expected_satang or p_reference_no is null or length(p_reference_no)>150
 then raise exception 'POS118_TRANSFER_INVALID'; end if;
 normalized:=regexp_replace(upper(btrim(p_reference_no)),'[[:space:]-]+','','g');
 if normalized !~ '^[A-Z0-9]{4,100}$' then raise exception 'POS118_TRANSFER_REFERENCE_REQUIRED'; end if;
 select * into e from app.pos118_lock_order_scope_v1(p_session,false);
 if not found then raise exception 'POS118_TRANSFER_SCOPE_DENIED'; end if;
 perform app.pos118_prelock_table_v1(p_order,e.shift_id,p_session);
 select * into o from public.orders x where x.id=p_order and x.tenant_id=e.tenant_id and x.branch_id=e.branch_id
  and x.shift_id=e.shift_id and x.pos_session_id=p_session and x.device_code='POS-118' and x.metadata ? 'pos118_order_v1' for update;
 if not found then raise exception 'POS118_TRANSFER_SCOPE_DENIED'; end if;
 if not exists(select 1 from app.pos118_direct_food_confirmation_v1 c where c.order_id=o.id
  and c.tenant_id=e.tenant_id and c.branch_id=e.branch_id and c.shift_id=e.shift_id and c.session_id=p_session)
 then raise exception 'POS118_TRANSFER_FOOD_CONFIRMATION_REQUIRED'; end if;
 if o.total_amount is distinct from o.grand_total or o.grand_total*100 is distinct from p_expected_satang::numeric
  or o.metadata ? 'pos118_refund_v1' or coalesce(o.cash_received,0)<>0 or coalesce(o.change_amount,0)<>0
 then raise exception 'POS118_TRANSFER_TOTAL_MISMATCH'; end if;
 expected:=p_expected_satang;
 select * into prior from app.pos118_manual_transfer_confirmations_v1 a where a.order_id=o.id;
 if found then
  if row(prior.tenant_id,prior.branch_id,prior.session_id,prior.shift_id,prior.actor_id,prior.request_id,prior.reference_no,prior.amount_satang)
   is distinct from row(e.tenant_id,e.branch_id,p_session,e.shift_id,e.user_id,p_request,normalized,expected) or o.status<>'completed'
  then raise exception 'POS118_TRANSFER_RETRY_CONFLICT'; end if;
  receipt:=app.pos118_paid_transfer_receipt_v1(o.id);
  return jsonb_build_object('order_id',o.id,'status','completed','total_satang',expected,'paid_satang',expected,'duplicate_request',true,'receipt',receipt);
 end if;
 if o.status<>'queued' or coalesce(o.paid_total,0)<>0 or o.payment_completed_at is not null or o.payment_completed_by is not null
  or exists(select 1 from public.payments p where p.order_id=o.id and p.tenant_id=e.tenant_id and p.branch_id=e.branch_id)
 then raise exception 'POS118_TRANSFER_UNPAID_REQUIRED'; end if;
 -- Manual tender is deliberately NOT an override of an active provider or
 -- verification path. Any provider intent/verification on this bill requires
 -- reconciliation instead of a second settlement.
 if exists(select 1 from public.pos_payment_provider_settings p where p.tenant_id=e.tenant_id
    and (p.branch_id=e.branch_id or p.branch_id is null) and p.is_active)
  or exists(select 1 from public.pos_payment_intents p where p.tenant_id=e.tenant_id and p.branch_id=e.branch_id and p.order_id=o.id)
  or exists(select 1 from public.transfer_payment_verifications p where p.tenant_id=e.tenant_id and p.branch_id=e.branch_id and p.order_id=o.id)
 then raise exception 'POS118_TRANSFER_PROVIDER_RECONCILIATION_REQUIRED'; end if;
 -- The exact branch lock serializes candidate confirmations; immutable
 -- unique reference prevents reuse even after a network interruption.
 if exists(select 1 from app.pos118_manual_transfer_confirmations_v1 a where a.request_id=p_request
    or (a.tenant_id=e.tenant_id and a.branch_id=e.branch_id and a.reference_no=normalized))
  or exists(select 1 from public.payments p where p.tenant_id=e.tenant_id and p.branch_id=e.branch_id
    and p.method::text in ('bank_transfer','transfer') and p.reference_no is not null
    and regexp_replace(upper(btrim(p.reference_no)),'[[:space:]-]+','','g')=normalized)
 then raise exception 'POS118_TRANSFER_REFERENCE_USED'; end if;
 insert into app.pos118_manual_transfer_confirmations_v1(order_id,tenant_id,branch_id,session_id,shift_id,actor_id,request_id,
  reference_no,amount_satang,confirmed_received)
 values(o.id,e.tenant_id,e.branch_id,p_session,e.shift_id,e.user_id,p_request,normalized,expected,true);
 insert into app.pos118_lifecycle_permits_v1(tx_id,order_id,action,actor_id,request_group,amount,reference_no)
 values(txid_current(),o.id,'transfer',e.user_id,'pos118-transfer:'||p_request::text,expected/100.0,normalized);
 select * into v from app.complete_pos_payment_tx(o.tenant_id,o.branch_id,o.id,e.user_id,
  jsonb_build_array(jsonb_build_object('method','bank_transfer','amount',expected/100.0,'reference_no',normalized)),
  'pos118-transfer:'||p_request::text);
 if v.total_paid*100 is distinct from expected::numeric or v.order_status<>'completed' or v.duplicate_request is distinct from false
 then raise exception 'POS118_TRANSFER_TOTAL_MISMATCH'; end if;
 update public.orders x set cash_received=0,change_amount=0 where x.id=o.id and x.tenant_id=e.tenant_id and x.branch_id=e.branch_id;
 perform app.pos118_finish_table_v1(o.id,false);
 delete from app.pos118_lifecycle_permits_v1 q where q.tx_id=txid_current() and q.order_id=o.id;
 receipt:=app.pos118_paid_transfer_receipt_v1(o.id);
 return jsonb_build_object('order_id',o.id,'status','completed','total_satang',expected,'paid_satang',expected,'duplicate_request',false,'receipt',receipt);
end;
$fn$;
revoke all on function public.pos118_confirm_manual_transfer_v1(uuid,uuid,uuid,bigint,bigint,text,boolean) from public,anon,authenticated,service_role;
grant execute on function public.pos118_confirm_manual_transfer_v1(uuid,uuid,uuid,bigint,bigint,text,boolean) to service_role;
commit;
