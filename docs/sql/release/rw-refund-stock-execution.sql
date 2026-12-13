-- Private transaction component, no API grants. The caller MUST first hold
-- checkout lifecycle locks, consume independent approval, verify physical
-- payment/return evidence and lock the accounting period; all effects commit
-- or roll back with the refund journal. Does not initiate a cash disbursement.
-- Tested against the marked synthetic VAT sale. Production release is separate.
create function app.rw_refund_restore_stock_v1(t uuid,b uuid,req uuid,refund uuid,actor uuid,replay boolean)
returns bigint language plpgsql volatile security invoker set search_path=pg_catalog,public,app set lock_timeout='3s' as $restore$
declare q public.rw_checkout_quotes%rowtype; i public.rw_cash_intents_v1%rowtype;
 ack public.rw_cash_resolution_audit_v1%rowtype; rev public.rw_cash_reversal_review_v1%rowtype;
 tender public.rw_checkout_tenders%rowtype; item record; stock public.ingredients%rowtype; n bigint; unique_items bigint; expected jsonb; move_key text;
begin
 if t is null or b is null or req is null or refund is null or actor is null or replay is null then raise exception 'RW_REFUND_STOCK_SCOPE';end if;
 select * into q from public.rw_checkout_quotes z where z.tenant_id=t and z.branch_id=b and z.request_id=req and z.actor_id=actor for share;
 if not found or q.vat_mode<>'exclusive' or q.vat_minor<=0 or q.discount_minor<>0 then raise exception 'RW_REFUND_STOCK_SCOPE';end if;
 select * into i from public.rw_cash_intents_v1 z where z.tenant_id=t and z.branch_id=b and z.request_id=req for update;
 if not found or i.resolved_at is null or i.actor_id is distinct from actor or i.request_hash is distinct from q.request_hash or i.device_id is distinct from q.device_id or i.shift_id is distinct from q.shift_id or i.expected_minor is distinct from q.payable_minor then raise exception 'RW_REFUND_ACK_REQUIRED';end if;
 select * into tender from public.rw_checkout_tenders z where z.tenant_id=t and z.branch_id=b and z.request_id=req for share;
 if not found or tender.cash_minor is distinct from q.payable_minor or tender.transfer_minor<>0 or tender.received_minor is distinct from i.received_minor or tender.change_minor is distinct from i.received_minor-i.expected_minor then raise exception 'RW_REFUND_TENDER_CONFLICT';end if;
 expected:=jsonb_build_object('status','snapshot_paid','requestId',req,'orderId',q.order_id,'paidMinor',q.payable_minor,'receivedMinor',tender.received_minor,'changeMinor',tender.change_minor);
 select * into ack from public.rw_cash_resolution_audit_v1 z where z.tenant_id=t and z.branch_id=b and z.request_id=req for share;
 if not found or ack.reason<>'paid_operator_ack' or ack.actor_id is distinct from actor or ack.order_id is distinct from q.order_id or ack.device_id is distinct from q.device_id or ack.resolved_at is distinct from i.resolved_at or ack.request_hash is distinct from q.request_hash or ack.evidence is distinct from expected then raise exception 'RW_REFUND_ACK_REQUIRED';end if;
 select * into rev from public.rw_cash_reversal_review_v1 z where z.tenant_id=t and z.branch_id=b and z.request_id=req for share;
 if not found or rev.actor_id is distinct from actor or rev.order_id is distinct from q.order_id or rev.device_id is distinct from q.device_id or rev.evidence is distinct from expected then raise exception 'RW_REFUND_REVERSAL_REQUIRED';end if;
 perform 1 from public.orders o where o.tenant_id=t and o.branch_id=b and o.id=q.order_id and o.status='completed' and o.grand_total*100=q.payable_minor and o.paid_total*100=q.payable_minor and o.tax_total*100=q.vat_minor for share;
 if not found then raise exception 'RW_REFUND_PAID_SOURCE_CONFLICT';end if;
 perform 1 from public.payments p where p.tenant_id=t and p.branch_id=b and p.order_id=q.order_id for share;
 if (select count(*) from public.payments p where p.tenant_id=t and p.branch_id=b and p.order_id=q.order_id)<>1 or not exists(select 1 from public.payments p where p.tenant_id=t and p.branch_id=b and p.order_id=q.order_id and p.status='paid' and p.method='cash' and p.amount*100=q.payable_minor and p.request_group_id=tender.payment_group_key) then raise exception 'RW_REFUND_PAID_SOURCE_CONFLICT';end if;
 perform 1 from public.rw_checkout_quote_lines l where l.tenant_id=t and l.branch_id=b and l.request_id=req order by l.ingredient_id for share;
 select count(*),count(distinct l.ingredient_id) into n,unique_items from public.rw_checkout_quote_lines l where l.tenant_id=t and l.branch_id=b and l.request_id=req;
 if n=0 or n<>unique_items or n<>jsonb_array_length(q.payload) then raise exception 'RW_REFUND_STOCK_CONFLICT';end if;
 perform 1 from public.stock_movements m where m.tenant_id=t and m.branch_id=b and m.ref_table='orders' and m.ref_id=q.order_id order by m.ingredient_id for share;
 if (select count(*) from public.stock_movements m where m.tenant_id=t and m.branch_id=b and m.ref_table='orders' and m.ref_id=q.order_id)<>(case when replay then 2*n else n end) then raise exception 'RW_REFUND_STOCK_CONFLICT';end if;
 for item in select l.ingredient_id,l.base_quantity,l.cogs_minor from public.rw_checkout_quote_lines l where l.tenant_id=t and l.branch_id=b and l.request_id=req order by l.ingredient_id loop
  if (select count(*) from public.stock_movements m where m.tenant_id=t and m.branch_id=b and m.ref_table='orders' and m.ref_id=q.order_id and m.ingredient_id=item.ingredient_id and m.movement_type='sale_deduction' and m.quantity_delta=-item.base_quantity)<>1 then raise exception 'RW_REFUND_STOCK_CONFLICT';end if;
  move_key:='rw-refund:'||refund::text||':'||item.ingredient_id::text;
  if replay then
   if (select count(*) from public.stock_movements m where m.tenant_id=t and m.branch_id=b and m.ref_table='orders' and m.ref_id=q.order_id and m.ingredient_id=item.ingredient_id and m.movement_type='sale_void_restore' and m.quantity_delta=item.base_quantity and m.request_id=move_key and m.created_by=actor)<>1 then raise exception 'RW_REFUND_STOCK_REPLAY_CONFLICT';end if;
  else
   select * into stock from public.ingredients z where z.id=item.ingredient_id and z.tenant_id=t and z.branch_id=b and z.base_unit='piece' for update;
   if not found or stock.quantity_on_hand<0 or stock.avg_unit_cost*item.base_quantity*100 is distinct from item.cogs_minor::numeric then raise exception 'RW_COMPENSATION_VALUATION_REVIEW';end if;
   update public.ingredients z set quantity_on_hand=stock.quantity_on_hand+item.base_quantity where z.id=stock.id and z.tenant_id=t and z.branch_id=b;
   insert into public.stock_movements(tenant_id,branch_id,ingredient_id,movement_type,quantity_delta,reason,ref_table,ref_id,created_by,request_id)
   values(t,b,stock.id,'sale_void_restore',item.base_quantity,'Full refund stock compensation','orders',q.order_id,actor,move_key);
  end if;
 end loop;
 return n;
end $restore$;
revoke all on function app.rw_refund_restore_stock_v1(uuid,uuid,uuid,uuid,uuid,boolean) from public,anon,authenticated,service_role;
