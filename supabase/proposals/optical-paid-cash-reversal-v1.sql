-- Scratch candidate only. DO NOT promote or enable before refund-aware close,
-- sales reporting, fiscal/finance integration and full exclusive writer review.
-- Full LAK cash return, all original items physically returned, same open shift.
-- Original sale, payment and sale stock ledger are immutable.
create table public.optical_cash_reversals (
 id uuid primary key default gen_random_uuid(),
 tenant_id uuid not null references public.tenants(id),
 branch_id uuid not null references public.branches(id),
 shift_id uuid not null references public.shifts(id),
 order_id uuid not null references public.orders(id),
 request_key text not null,
 actor_user_id uuid not null references public.users_profiles(id),
 approval_id uuid not null references public.manager_pin_approvals(id),
 amount numeric not null check(amount>0 and amount=trunc(amount)),
 reason text not null check(char_length(reason) between 3 and 300),
 evidence_ref text not null check(char_length(evidence_ref) between 3 and 180),
 created_at timestamptz not null default clock_timestamp(),
 unique(tenant_id,branch_id,order_id),
 unique(tenant_id,branch_id,request_key),
 unique(approval_id),
 unique(id,tenant_id,branch_id)
);
create table public.optical_cash_reversal_stock (
 reversal_id uuid not null,tenant_id uuid not null,branch_id uuid not null,
 sale_ledger_id uuid not null references public.optical_pos_sale_stock_ledger(id),
 product_id uuid not null references public.products(id),
 stock_bin_id uuid not null references public.optical_stock_bins(id),
 quantity integer not null check(quantity>0),
 before_on_hand integer not null check(before_on_hand>=0),
 after_on_hand integer not null check(after_on_hand=before_on_hand+quantity),
 primary key(reversal_id,sale_ledger_id),unique(sale_ledger_id),
 foreign key(reversal_id,tenant_id,branch_id) references public.optical_cash_reversals(id,tenant_id,branch_id)
);
alter table public.optical_cash_reversals enable row level security;
alter table public.optical_cash_reversal_stock enable row level security;
revoke all on public.optical_cash_reversals,public.optical_cash_reversal_stock from public,anon,authenticated,service_role;
grant select,insert on public.optical_cash_reversals,public.optical_cash_reversal_stock to service_role;

create or replace function public.optical_record_full_cash_reversal_v1(
 p_tenant_id uuid,p_branch_id uuid,p_shift_id uuid,p_order_id uuid,p_actor uuid,p_approval_id uuid,
 p_request_key text,p_amount numeric,p_reason text,p_evidence_ref text,p_cash_returned boolean,p_all_items_returned boolean
) returns uuid
language plpgsql security invoker set search_path=pg_catalog,public set lock_timeout='5s'
as $$
declare
 o public.orders%rowtype;s public.shifts%rowtype;t public.optical_cash_tender_snapshots%rowtype;
 prior public.optical_cash_reversals%rowtype;l public.optical_pos_sale_stock_ledger%rowtype;
 b public.optical_stock_bins%rowtype;r_id uuid;v_role text;v_approver uuid;v_now timestamptz;
begin
 if p_tenant_id is null or p_branch_id is null or p_shift_id is null or p_order_id is null or p_actor is null or p_approval_id is null
 or p_request_key is null or char_length(btrim(p_request_key)) not between 8 and 180
 or p_amount is null or p_amount<=0 or p_amount<>trunc(p_amount)
 or p_reason is null or char_length(btrim(p_reason)) not between 3 and 300
 or p_evidence_ref is null or char_length(btrim(p_evidence_ref)) not between 3 and 180
 or p_cash_returned is distinct from true or p_all_items_returned is distinct from true
 then raise exception 'OPTICAL_REVERSAL_INVALID';end if;
 select r.role::text into v_role from public.user_branch_roles r
 join public.users_profiles u on u.id=r.user_id
 join public.branches br on br.id=r.branch_id and br.tenant_id=r.tenant_id
 where r.tenant_id=p_tenant_id and r.branch_id=p_branch_id and r.user_id=p_actor
 and r.role::text in ('owner','manager') and u.is_active and u.archived_at is null
 and u.platform_role::text is distinct from 'it_admin' and br.is_active limit 1;
 if v_role is null then raise exception 'OPTICAL_REVERSAL_FORBIDDEN';end if;
 select * into o from public.orders where id=p_order_id and tenant_id=p_tenant_id and branch_id=p_branch_id for update;
 if not found or o.shift_id is distinct from p_shift_id then raise exception 'OPTICAL_REVERSAL_ORDER_INVALID';end if;
 -- Exact retry returns original record, never restores twice.
 select * into prior from public.optical_cash_reversals where tenant_id=p_tenant_id and branch_id=p_branch_id and order_id=p_order_id;
 if found then
  if prior.actor_user_id=p_actor and prior.approval_id=p_approval_id and prior.request_key=btrim(p_request_key)
  and prior.amount=p_amount and prior.reason=btrim(p_reason) and prior.evidence_ref=btrim(p_evidence_ref) then return prior.id;end if;
  raise exception 'OPTICAL_REVERSAL_ALREADY_RECORDED';
 end if;
 select * into s from public.shifts where id=p_shift_id and tenant_id=p_tenant_id and branch_id=p_branch_id for share;
 if not found or s.status::text<>'open' or s.metadata->>'business_shift_mode' is distinct from 'optical_daily'
 or s.metadata->>'optical_currency' is distinct from 'LAK' or s.metadata->>'optical_timezone' is distinct from 'Asia/Vientiane'
 or s.opened_at is null or (s.opened_at at time zone 'Asia/Vientiane')::date<>(clock_timestamp() at time zone 'Asia/Vientiane')::date
 then raise exception 'OPTICAL_REVERSAL_SHIFT_INVALID';end if;
 if public.optical_cash_recovery_evidence_v1(p_tenant_id,p_branch_id,p_actor,p_order_id) is distinct from 'sealed_cash_database_evidence'
 then raise exception 'OPTICAL_REVERSAL_EVIDENCE_INVALID';end if;
 select * into t from public.optical_cash_tender_snapshots where tenant_id=p_tenant_id and branch_id=p_branch_id and order_id=p_order_id;
 if not found or t.cash_due<>p_amount or o.metadata->>'currency_code' is distinct from 'LAK'
 or o.order_type::text is distinct from 'takeaway' or o.table_id is not null
 or o.tax_total is distinct from 0 or o.paid_total is distinct from p_amount
 or o.payment_completed_at is null or o.payment_completed_at<s.opened_at
 or o.payment_completed_at>clock_timestamp()
 or exists(select 1 from public.pos_tax_invoices i where i.order_id=p_order_id)
 -- Conservative pilot exclusion: any accounting documents in this tenant
 -- require a separate financial compensating writer, not this cash-only RPC.
 or exists(select 1 from public.finance_accounting_documents d where d.tenant_id=p_tenant_id)
 or exists(select 1 from public.transfer_payment_verifications v where v.order_id=p_order_id)
 or exists(select 1 from public.pos_payment_intents i where i.order_id=p_order_id)
 then raise exception 'OPTICAL_REVERSAL_FINANCE_REVIEW_REQUIRED';end if;
 select a.approved_by into v_approver from public.manager_pin_approvals a
 join public.user_branch_roles r on r.user_id=a.approved_by and r.tenant_id=a.tenant_id and r.branch_id=a.branch_id
 join public.users_profiles u on u.id=r.user_id
 where a.id=p_approval_id and a.tenant_id=p_tenant_id and a.branch_id=p_branch_id
 and a.requested_by=p_actor and a.action::text='sales_record_delete' and a.target_table='orders' and a.target_id=p_order_id
 and a.consumed_at is null and a.expires_at>clock_timestamp()
 and r.role::text in ('owner','manager') and u.is_active and u.archived_at is null and u.platform_role::text is distinct from 'it_admin'
 limit 1 for update of a;
 if not found then raise exception 'OPTICAL_REVERSAL_APPROVAL_INVALID';end if;
 -- Serialize with stock changes in deterministic product then bin order.
 perform 1 from public.products p where p.tenant_id=p_tenant_id and p.branch_id=p_branch_id
 and p.id in(select x.product_id from public.optical_pos_sale_stock_ledger x where x.tenant_id=p_tenant_id and x.branch_id=p_branch_id and x.order_id=p_order_id)
 order by p.id for no key update;
 v_now:=clock_timestamp();
 if (s.opened_at at time zone 'Asia/Vientiane')::date<>(v_now at time zone 'Asia/Vientiane')::date then raise exception 'OPTICAL_REVERSAL_SHIFT_INVALID';end if;
 insert into public.optical_cash_reversals(tenant_id,branch_id,shift_id,order_id,request_key,actor_user_id,approval_id,amount,reason,evidence_ref,created_at)
 values(p_tenant_id,p_branch_id,p_shift_id,p_order_id,btrim(p_request_key),p_actor,p_approval_id,p_amount,btrim(p_reason),btrim(p_evidence_ref),v_now) returning id into r_id;
 for l in select * from public.optical_pos_sale_stock_ledger where tenant_id=p_tenant_id and branch_id=p_branch_id and order_id=p_order_id order by product_id,stock_bin_id loop
  select * into b from public.optical_stock_bins where id=l.stock_bin_id and tenant_id=p_tenant_id and branch_id=p_branch_id and product_id=l.product_id for update;
  if not found or b.currency_code is distinct from 'LAK' or b.on_hand::bigint+l.quantity>2147483647 then raise exception 'OPTICAL_REVERSAL_BIN_INVALID';end if;
  update public.optical_stock_bins set on_hand=b.on_hand+l.quantity,updated_at=v_now where id=b.id and tenant_id=p_tenant_id and branch_id=p_branch_id;
  insert into public.optical_cash_reversal_stock(reversal_id,tenant_id,branch_id,sale_ledger_id,product_id,stock_bin_id,quantity,before_on_hand,after_on_hand)
  values(r_id,p_tenant_id,p_branch_id,l.id,l.product_id,l.stock_bin_id,l.quantity,b.on_hand,b.on_hand+l.quantity);
 end loop;
 update public.manager_pin_approvals set consumed_at=v_now where id=p_approval_id and consumed_at is null and expires_at>v_now;
 if not found then raise exception 'OPTICAL_REVERSAL_APPROVAL_INVALID';end if;
 insert into public.audit_logs(tenant_id,branch_id,actor_user_id,actor_role,action,target_table,target_id,metadata)
 values(p_tenant_id,p_branch_id,p_actor,v_role,'optical_full_cash_reversal_recorded','orders',p_order_id,
 jsonb_build_object('reversal_id',r_id,'approval_id',p_approval_id,'approved_by',v_approver,'amount_lak',p_amount,'reason',btrim(p_reason),'evidence_ref',btrim(p_evidence_ref),'operator_attested_cash_returned',true,'operator_attested_all_items_returned',true));
 return r_id;
end;
$$;
revoke all on function public.optical_record_full_cash_reversal_v1(uuid,uuid,uuid,uuid,uuid,uuid,text,numeric,text,text,boolean,boolean) from public,anon,authenticated;
grant execute on function public.optical_record_full_cash_reversal_v1(uuid,uuid,uuid,uuid,uuid,uuid,text,numeric,text,text,boolean,boolean) to service_role;
