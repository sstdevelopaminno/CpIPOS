-- Candidate only; live INVOKER definitions captured read-only. No migrations or production writes.
CREATE OR REPLACE FUNCTION public.optical_open_with_deposit_tx(p_tenant_id uuid, p_branch_id uuid, p_actor uuid, p_shift_id uuid, p_customer_id uuid, p_seller_id uuid, p_items jsonb, p_discount_lak numeric, p_order_request_id uuid, p_payment_request_id uuid, p_amount_lak numeric, p_method text, p_transfer_reference text DEFAULT NULL::text, p_verified_by uuid DEFAULT NULL::uuid)
 RETURNS TABLE(work_order_id uuid, payment_id uuid, paid_total numeric, remaining_amount numeric, duplicate_request boolean)
 LANGUAGE plpgsql
 SET search_path TO 'pg_catalog', 'public', 'app'
AS $function$
declare v_order record;v_payment record;
begin
 if p_order_request_id is null or p_payment_request_id is null
   or p_order_request_id=p_payment_request_id
 then raise exception 'OPTICAL_IDEMPOTENCY_KEYS_INVALID';end if;
 select * into v_order from public.optical_create_work_order_tx(
   p_tenant_id,p_branch_id,p_actor,p_seller_id,p_customer_id,
   null,p_items,p_discount_lak,p_order_request_id,null,null);
 if not found or v_order.work_order_id is null
 then raise exception 'OPTICAL_ATOMIC_CREATE_FAILED';end if;
 -- Repeated booking UUID must replay the original initial tender only.
 -- A new payment request belongs to the separate balance-payment API.
 if v_order.duplicate_request and not exists(
   select 1 from public.optical_payment_ledger l
   where l.tenant_id=p_tenant_id and l.branch_id=p_branch_id and l.work_order_id=v_order.work_order_id
     and l.request_id=p_payment_request_id and l.cumulative_paid=l.amount
 ) then raise exception 'OPTICAL_INITIAL_DEPOSIT_IDEMPOTENCY_CONFLICT';end if;
 select * into v_payment from public.optical_post_deposit_tx(
   p_tenant_id,p_branch_id,v_order.work_order_id,p_actor,p_shift_id,
   p_payment_request_id,p_amount_lak,p_method,p_transfer_reference,p_verified_by);
 if not found or v_payment.payment_id is null
 then raise exception 'OPTICAL_ATOMIC_PAYMENT_FAILED';end if;
 return query select v_order.work_order_id,v_payment.payment_id,
   v_payment.paid_total,v_payment.remaining_amount,v_payment.duplicate_request;
end;
$function$;
CREATE OR REPLACE FUNCTION public.optical_open_with_deposit_due_v1(p_tenant_id uuid, p_branch_id uuid, p_actor uuid, p_shift_id uuid, p_customer_id uuid, p_seller_id uuid, p_items jsonb, p_discount_lak numeric, p_order_request_id uuid, p_payment_request_id uuid, p_amount_lak numeric, p_method text, p_transfer_reference text, p_verified_by uuid, p_due_date date)
 RETURNS TABLE(work_order_id uuid, payment_id uuid, paid_total numeric, remaining_amount numeric, duplicate_request boolean)
 LANGUAGE plpgsql
 SET search_path TO 'pg_catalog', 'public', 'app'
AS $function$
declare v record;v_due timestamptz;v_original_due timestamptz;
begin
 if current_user is distinct from 'service_role'
 then raise exception 'OPTICAL_DEPOSIT_SERVICE_ROLE_REQUIRED' using errcode='42501';end if;
 if p_due_date is null or p_due_date<(now() at time zone 'Asia/Bangkok')::date
    or p_due_date>(now() at time zone 'Asia/Bangkok')::date+1825
 then raise exception 'OPTICAL_DUE_DATE_INVALID' using errcode='22023';end if;
 v_due:=(p_due_date::timestamp + interval '12 hours') at time zone 'Asia/Bangkok';
 -- The existing atomic financial transaction and its stock/idempotency locks
 -- are the single source of truth; failure to persist due date rolls back all.
 select * into strict v from public.optical_open_with_deposit_tx(
  p_tenant_id,p_branch_id,p_actor,p_shift_id,p_customer_id,p_seller_id,p_items,
  p_discount_lak,p_order_request_id,p_payment_request_id,p_amount_lak,p_method,
  p_transfer_reference,p_verified_by
 );
 select w.due_at into v_original_due from public.optical_work_orders w
 where w.id=v.work_order_id and w.tenant_id=p_tenant_id and w.branch_id=p_branch_id for update;
 if v.duplicate_request then
   if v_original_due is distinct from v_due then
      raise exception 'OPTICAL_DUE_DATE_IDEMPOTENCY_CONFLICT' using errcode='22023';
   end if;
 else
   update public.optical_work_orders w set due_at=v_due,updated_at=now()
   where w.id=v.work_order_id and w.tenant_id=p_tenant_id and w.branch_id=p_branch_id;
   if not found then raise exception 'OPTICAL_DUE_DATE_ORDER_NOT_FOUND';end if;
 end if;
 return query select v.work_order_id::uuid,v.payment_id::uuid,
   v.paid_total::numeric,v.remaining_amount::numeric,v.duplicate_request::boolean;
end;$function$;
revoke all on function public.optical_open_with_deposit_tx(uuid,uuid,uuid,uuid,uuid,uuid,jsonb,numeric,uuid,uuid,numeric,text,text,uuid),public.optical_open_with_deposit_due_v1(uuid,uuid,uuid,uuid,uuid,uuid,jsonb,numeric,uuid,uuid,numeric,text,text,uuid,date) from public,anon,authenticated;
grant execute on function public.optical_open_with_deposit_tx(uuid,uuid,uuid,uuid,uuid,uuid,jsonb,numeric,uuid,uuid,numeric,text,text,uuid),public.optical_open_with_deposit_due_v1(uuid,uuid,uuid,uuid,uuid,uuid,jsonb,numeric,uuid,uuid,numeric,text,text,uuid,date) to service_role;
