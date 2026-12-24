-- Scoped POS-118 cashier payment presentation. No payment, order or stock mutation.
begin;
create or replace function public.pos118_set_payment_method_lock_tx(
  p_tenant_id uuid, p_branch_id uuid, p_table_id uuid, p_order_id uuid,
  p_locked boolean, p_method text
)
returns table(table_session_id uuid, table_id uuid, order_id uuid, status text)
language plpgsql security definer
set search_path to pg_catalog, public, app
set lock_timeout to '5s'
as $$
#variable_conflict use_column
declare
  v_lock record;
  v_order public.orders%rowtype;
begin
  if p_tenant_id is distinct from '81c69db0-930a-4312-9319-80fcf61b4449'::uuid
     or p_branch_id is distinct from '98845064-c288-42ad-bf7c-80185e40c90b'::uuid
     or p_locked is distinct from true
     or p_method is null or p_method not in ('cash','bank_transfer') then
    raise exception 'POS118_CHECKOUT_SCOPE_MISMATCH';
  end if;
  -- The original routine locks session, table and order; locks remain held
  -- through the marker write. Concurrent method switches cannot mislabel a lock.
  select * into strict v_lock from app.set_table_payment_lock_tx(p_tenant_id,p_branch_id,p_table_id,p_order_id,true);
  select * into strict v_order from public.orders o
    where o.id=p_order_id and o.tenant_id=p_tenant_id and o.branch_id=p_branch_id and o.table_id=p_table_id;
  -- Preserve the baseline lock behavior for zero/part-paid/unsupported bills.
  -- Such bills must not display a public transfer QR. The new lock revision
  -- invalidates the previous marker, and remove it explicitly as well.
  if v_order.status::text not in ('draft','queued','preparing') or coalesce(v_order.paid_total,0)<>0
     or v_order.grand_total is null or v_order.grand_total<=0 then
    update public.table_bill_sessions s set metadata=s.metadata-'pos118_qr_checkout'
      where s.id=v_lock.table_session_id and s.tenant_id=p_tenant_id and s.branch_id=p_branch_id;
    return query select v_lock.table_session_id,p_table_id,p_order_id,v_lock.status;
    return;
  end if;
  update public.table_bill_sessions s
    set metadata=s.metadata||jsonb_build_object('pos118_qr_checkout',
      jsonb_build_object('method',p_method,'order_id',p_order_id,'order_revision',v_order.updated_at,
                        'lock_revision',s.metadata->>'payment_lock_updated_at','total',v_order.grand_total))
    where s.id=v_lock.table_session_id and s.tenant_id=p_tenant_id and s.branch_id=p_branch_id
      and s.table_id=p_table_id and s.order_id=p_order_id and s.status='pending_payment' and s.closed_at is null
      and s.metadata->>'payment_lock_status'='pending_payment'
      and s.metadata->>'payment_lock_updated_at' is not null;
  if not found then raise exception 'POS118_CHECKOUT_CHANGED'; end if;
  return query select v_lock.table_session_id,p_table_id,p_order_id,v_lock.status;
end;
$$;
revoke all on function public.pos118_set_payment_method_lock_tx(uuid,uuid,uuid,uuid,boolean,text) from public,anon,authenticated;
grant execute on function public.pos118_set_payment_method_lock_tx(uuid,uuid,uuid,uuid,boolean,text) to service_role;
commit;
