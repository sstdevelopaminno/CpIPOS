-- Candidate only. Never run against live customer data before review and migration approval.
-- Unlike the general void RPC, this function never deletes payments or restores stock.
create or replace function public.optical_cancel_unpaid_pending_v1(
 p_tenant_id uuid,p_branch_id uuid,p_shift_id uuid,p_order_id uuid,
 p_actor uuid,p_approval_id uuid,p_reason text,p_confirm_no_external_tender boolean
) returns table(order_id uuid,order_status text,duplicate_request boolean)
language plpgsql security invoker
set search_path=pg_catalog,public,app
set lock_timeout='5s'
as $cancel$
declare
 v_order public.orders%rowtype;
 v_shift public.shifts%rowtype;
 v_approval public.manager_pin_approvals%rowtype;
 v_role text;
 v_reason text;
begin
 if current_user<>'service_role' then raise exception 'OPTICAL_CANCEL_SERVICE_ROLE_REQUIRED';end if;
 if p_tenant_id is null or p_branch_id is null or p_shift_id is null or p_order_id is null
  or p_actor is null or p_approval_id is null or p_confirm_no_external_tender is distinct from true
  or length(btrim(coalesce(p_reason,''))) not between 8 and 500
 then raise exception 'OPTICAL_CANCEL_CONFIRMATION_REQUIRED';end if;
 v_reason:=btrim(p_reason);
 select r.role::text into v_role from public.user_branch_roles r
 join public.users_profiles u on u.id=r.user_id
 join public.branches b on b.id=r.branch_id and b.tenant_id=r.tenant_id
 where r.user_id=p_actor and r.tenant_id=p_tenant_id and r.branch_id=p_branch_id
  and r.role::text in ('owner','manager','staff') and u.is_active and u.archived_at is null and b.is_active
 limit 1;
 if v_role is null then raise exception 'OPTICAL_CANCEL_ACTOR_DENIED';end if;
 if (select count(*) from public.tenant_subscription_contracts c
     where c.tenant_id=p_tenant_id and c.status in ('active','trial') and (c.ended_at is null or c.ended_at>now()))<>1
  or not exists(select 1 from public.tenant_subscription_contracts c join public.subscription_packages pkg on pkg.id=c.package_id
   where c.tenant_id=p_tenant_id and c.status in ('active','trial') and (c.ended_at is null or c.ended_at>now())
   and lower(pkg.code)='custom' and c.metadata->'sales_modes'->'optical_retail'='true'::jsonb)
 then raise exception 'OPTICAL_CANCEL_ENTITLEMENT_DENIED';end if;
 -- Same parent-order lock as the payment RPC. Never cancel a concurrent committed checkout.
 select * into v_order from public.orders o where o.id=p_order_id and o.tenant_id=p_tenant_id
  and o.branch_id=p_branch_id and o.shift_id=p_shift_id for update;
 if not found then raise exception 'OPTICAL_CANCEL_ORDER_NOT_FOUND';end if;
 if v_order.status::text='cancelled' and v_order.cancellation_approval_id=p_approval_id
  and v_order.cancelled_by=p_actor and v_order.cancelled_reason=v_reason
  and exists(select 1 from public.audit_logs a where a.tenant_id=p_tenant_id and a.branch_id=p_branch_id
    and a.target_id=p_order_id and a.action='optical_unpaid_pending_cancelled'
    and a.metadata->>'approval_id'=p_approval_id::text)
 then return query select p_order_id,'cancelled'::text,true;return;end if;
 if v_order.status::text<>'queued' or v_order.order_type::text<>'takeaway' or v_order.channel::text<>'walk_home'
  or v_order.table_id is not null or v_order.metadata->>'work_order_id' is not null
  or v_order.metadata->>'optical_work_order_id' is not null
 then raise exception 'OPTICAL_CANCEL_ORDER_NOT_ELIGIBLE';end if;
 select * into v_shift from public.shifts s where s.id=p_shift_id and s.tenant_id=p_tenant_id
  and s.branch_id=p_branch_id and s.status::text='open' for update nowait;
 if not found or v_shift.metadata->>'business_shift_mode' is distinct from 'optical_daily'
 then raise exception 'OPTICAL_CANCEL_SHIFT_NOT_ACTIVE';end if;
 if v_role='staff' and v_shift.opened_by is distinct from p_actor then raise exception 'OPTICAL_CANCEL_SHIFT_OWNER_REQUIRED';end if;
 -- Fail closed on even a zero-amount payment row or an out-of-scope ledger reference.
 if v_order.paid_total is distinct from 0 or v_order.payment_completed_at is not null
  or v_order.payment_completed_by is not null or v_order.cash_received is not null or v_order.change_amount is not null
  or exists(select 1 from public.payments p where p.order_id=p_order_id)
  or exists(select 1 from public.transfer_payment_verifications v where v.order_id=p_order_id)
  or exists(select 1 from public.optical_pos_sale_stock_ledger l where l.order_id=p_order_id)
  or exists(select 1 from public.stock_movements m where m.ref_table='orders' and m.ref_id=p_order_id)
  or exists(select 1 from public.table_bill_sessions s where s.order_id=p_order_id)
  or exists(select 1 from public.kitchen_tickets k where k.order_id=p_order_id)
 then raise exception 'OPTICAL_CANCEL_FINANCIAL_REVIEW_REQUIRED';end if;
 if not exists(select 1 from public.order_items i where i.order_id=p_order_id)
  or exists(select 1 from public.order_items i left join public.products p
   on p.id=i.product_id and p.tenant_id=p_tenant_id and p.branch_id=p_branch_id
   where i.order_id=p_order_id and (i.tenant_id is distinct from p_tenant_id
    or i.branch_id is distinct from p_branch_id or p.id is null
    or p.metadata->>'business_mode' is distinct from 'optical_retail'))
 then raise exception 'OPTICAL_CANCEL_PRODUCT_SCOPE_INVALID';end if;
 select * into v_approval from public.manager_pin_approvals a
 where a.id=p_approval_id and a.tenant_id=p_tenant_id and a.branch_id=p_branch_id
  and a.action::text='cancel_bill' and a.target_table='orders' and a.target_id=p_order_id
  and a.requested_by=p_actor and a.consumed_at is null and a.expires_at>now() for update;
 if not found or not exists(select 1 from public.user_branch_roles r join public.users_profiles u on u.id=r.user_id
  where r.user_id=v_approval.approved_by and r.tenant_id=p_tenant_id and r.branch_id=p_branch_id
   and r.role::text in ('owner','manager') and u.is_active and u.archived_at is null)
 then raise exception 'OPTICAL_CANCEL_APPROVAL_INVALID';end if;
 -- Preserve all original prices, totals, currency metadata and order items.
 update public.orders o set status='cancelled',cancelled_by=p_actor,cancelled_reason=v_reason,
  cancellation_approval_id=p_approval_id,updated_at=now()
 where o.id=p_order_id and o.tenant_id=p_tenant_id and o.branch_id=p_branch_id;
 update public.manager_pin_approvals a set consumed_at=now()
 where a.id=p_approval_id and a.tenant_id=p_tenant_id and a.branch_id=p_branch_id;
 insert into public.audit_logs(tenant_id,branch_id,actor_user_id,actor_role,action,target_table,target_id,metadata)
 values(p_tenant_id,p_branch_id,p_actor,v_role,'optical_unpaid_pending_cancelled','orders',p_order_id,
 jsonb_build_object('approval_id',p_approval_id,'shift_id',p_shift_id,'reason',v_reason,
 'confirmed_no_external_tender',true,'stock_changed',false,'payment_rows_deleted',0));
 return query select p_order_id,'cancelled'::text,false;
end;
$cancel$;
revoke all on function public.optical_cancel_unpaid_pending_v1(uuid,uuid,uuid,uuid,uuid,uuid,text,boolean) from public,anon,authenticated;
grant execute on function public.optical_cancel_unpaid_pending_v1(uuid,uuid,uuid,uuid,uuid,uuid,text,boolean) to service_role;
