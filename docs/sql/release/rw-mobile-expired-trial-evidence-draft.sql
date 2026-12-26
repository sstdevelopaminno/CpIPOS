-- Review-only internal evidence reader; no API access, payment acknowledgment,
-- lifecycle mutation, close or sale authorization. Retains canonical evidence tests.
create function app.rw_mobile_expired_trial_payment_evidence_v1(p_tenant uuid,p_branch uuid,p_actor uuid,p_session uuid,p_request uuid)
returns jsonb language plpgsql stable security invoker set search_path=pg_catalog,public,app as $status$
declare s public.pos_sessions%rowtype;i public.rw_cash_intents_v1%rowtype;q public.rw_checkout_quotes%rowtype;t public.rw_checkout_tenders%rowtype;
 unknown_result jsonb:=jsonb_build_object('status','unknown','requestId',p_request);review_result jsonb:=jsonb_build_object('status','review_required','requestId',p_request);tender jsonb;
begin
 -- Internal review only: historical session identity, not live selling authority.
 select * into s from public.pos_sessions where id=p_session and tenant_id=p_tenant and branch_id=p_branch and user_id=p_actor and role='staff' and metadata->>'source'='mobile_counter_pilot' and device_id is not null;
 if not found then return unknown_result;end if;
 select * into i from public.rw_cash_intents_v1 where tenant_id=p_tenant and branch_id=p_branch and request_id=p_request and actor_id=p_actor and session_id=p_session and device_id=s.device_id;
 if not found then return unknown_result;end if;
 if (select count(*) from public.tenant_subscription_contracts c where c.tenant_id=p_tenant and c.status in ('active','trial') and (c.ended_at is null or c.ended_at>clock_timestamp()))<>0
 or (select count(*) from public.tenant_subscription_contracts c join public.subscription_packages pkg on pkg.id=c.package_id
 join public.tenant_data_lifecycle l on l.tenant_id=c.tenant_id join public.tenant_subscription_runtime r on r.tenant_id=c.tenant_id
 where c.tenant_id=p_tenant and c.status='trial' and c.amount_per_cycle=0 and c.currency='THB'
 and lower(trim(pkg.code))='custom' and c.started_at<=i.created_at and i.created_at<c.ended_at and c.ended_at<=clock_timestamp()
 and l.lifecycle_status='expired' and l.trial_expires_at=c.ended_at and l.data_home='primary' and l.desired_data_home='primary' and l.migration_status in ('idle','complete') and not l.access_locked and l.lock_reason is null
 and r.lifecycle_status='expired' and r.expires_at=c.ended_at and not r.access_locked and r.lock_reason is null
 and c.metadata->'sales_modes'->'retail_wholesale'='true'::jsonb
 and not exists(select 1 from unnest(array['takeaway','home','dine_in','buffet_table','delivery','optical_retail','recycling']) k where c.metadata->'sales_modes'->k='true'::jsonb)
 and c.metadata->'mobile_counter_pilot'->'enabled'='true'::jsonb and c.metadata->'mobile_counter_pilot'->'trial_sales_enabled'='true'::jsonb
 and jsonb_typeof(c.metadata->'mobile_counter_pilot'->'branch_ids')='array' and c.metadata->'mobile_counter_pilot'->'branch_ids' ? p_branch::text
 )<>1
 or not exists(select 1 from public.tenants shop join public.branches b on b.tenant_id=shop.id where shop.id=p_tenant and b.id=p_branch and shop.is_active and b.is_active)
 or not exists(select 1 from public.branch_devices d where d.tenant_id=p_tenant and d.branch_id=p_branch and d.id=s.device_id and d.device_code=s.device_code and d.metadata->'mobile_counter'='true'::jsonb)
 or not exists(select 1 from public.shifts h where h.id=i.shift_id and h.tenant_id=p_tenant and h.branch_id=p_branch and h.opened_by=p_actor and h.device_code=s.device_code and h.metadata->>'opened_via'='mobile_counter_pilot' and h.metadata->>'session_id'=p_session::text)
 then return unknown_result;end if;
 -- The historical intent is independently authenticated even if no quote exists.
 if i.request_hash<>encode(sha256(convert_to(jsonb_build_array(i.tenant_id,i.branch_id,i.actor_id,i.session_id,i.device_id,i.shift_id,i.request_id,i.payload,i.expected_minor,i.received_minor,i.price_mode,i.policy_id,i.policy_revision)::text,'UTF8')),'hex') then return review_result;end if;
 if exists(select 1 from public.rw_cash_cancel_audit_v1 c where c.tenant_id=p_tenant and c.branch_id=p_branch and c.request_id=p_request) then
  if i.resolved_at is not null and exists(select 1 from public.rw_cash_cancel_audit_v1 c where c.tenant_id=p_tenant and c.branch_id=p_branch and c.request_id=p_request and c.request_hash=i.request_hash and c.actor_id=i.actor_id and c.session_id=i.session_id and c.device_id=i.device_id and c.shift_id=i.shift_id and c.created_at=i.resolved_at and c.created_at>=i.created_at and c.created_at<(select l.trial_expires_at from public.tenant_data_lifecycle l where l.tenant_id=p_tenant)) and not exists(select 1 from public.rw_checkout_quotes where tenant_id=p_tenant and branch_id=p_branch and request_id=p_request) and not exists(select 1 from public.orders where tenant_id=p_tenant and branch_id=p_branch and request_id='rw-live:'||p_request::text) then return jsonb_build_object('status','cancelled_uncommitted','requestId',p_request,'readOnly',true,'operatorReviewRequired',true);end if;
  return review_result;
 end if;
 select * into q from public.rw_checkout_quotes where tenant_id=p_tenant and branch_id=p_branch and request_id=p_request;
 if not found then
  if i.resolved_at is not null or exists(select 1 from public.orders where tenant_id=p_tenant and branch_id=p_branch and request_id='rw-live:'||p_request::text) then return review_result;end if;
  return jsonb_build_object('status','registered_unknown','requestId',p_request,'readOnly',true,'operatorReviewRequired',true);
 end if;
 -- Canonical quote uses transaction time, not the intent wall-clock time.
 -- Keep the original strict pre-expiry cutoff without comparing those clocks.
 if q.created_at>=(select l.trial_expires_at from public.tenant_data_lifecycle l where l.tenant_id=p_tenant) then return review_result;end if;
 select * into t from public.rw_checkout_tenders where tenant_id=p_tenant and branch_id=p_branch and request_id=p_request;
 if not found then return review_result;end if;
 tender:=jsonb_build_object('cashReceivedMinor',i.received_minor,'changeMinor',i.received_minor-i.expected_minor,'lines',jsonb_build_array(jsonb_build_object('method','cash','amountMinor',i.expected_minor)));
 if q.request_hash<>i.request_hash or q.actor_id<>i.actor_id or q.device_id<>i.device_id or q.session_id<>i.session_id or q.shift_id<>i.shift_id or q.payload is distinct from i.payload or q.price_mode<>i.price_mode or q.policy_id<>i.policy_id or q.policy_revision<>i.policy_revision
 or q.vat_mode<>'disabled' or q.rate_bps<>0 or q.gross_minor<>i.expected_minor or q.net_minor<>i.expected_minor or q.payable_minor<>i.expected_minor or q.discount_minor<>0 or q.vat_minor<>0
 or t.payment_group_key<>'rw-live-cash:'||p_request::text or t.cash_minor<>i.expected_minor or t.transfer_minor<>0 or t.received_minor<>i.received_minor or t.change_minor<>i.received_minor-i.expected_minor or t.snapshot is distinct from tender or t.tender_hash<>encode(sha256(convert_to(tender::text,'UTF8')),'hex')
 or not exists(select 1 from public.rw_checkout_document_identity x where x.tenant_id=p_tenant and x.branch_id=p_branch and x.request_id=p_request and x.buyer_snapshot is null and x.identity_hash=encode(sha256(convert_to(jsonb_build_array(x.seller_snapshot,x.buyer_snapshot,x.item_snapshot)::text,'UTF8')),'hex'))
 or not exists(select 1 from public.orders o where o.id=q.order_id and o.tenant_id=p_tenant and o.branch_id=p_branch and o.request_id='rw-live:'||p_request::text and o.status='completed' and o.pos_session_id=i.session_id and o.cashier_user_id=i.actor_id and o.shift_id=i.shift_id and o.grand_total*100=i.expected_minor and o.paid_total*100=i.expected_minor and o.tax_total=0 and o.cash_received*100=i.received_minor and o.change_amount*100=t.change_minor and o.metadata->'rw_fiscal_snapshot'=q.fiscal_snapshot)
 or (select count(*) from public.payments x where x.tenant_id=p_tenant and x.branch_id=p_branch and x.order_id=q.order_id)<>1
 or not exists(select 1 from public.payments x where x.tenant_id=p_tenant and x.branch_id=p_branch and x.order_id=q.order_id and x.method='cash' and x.amount*100=i.expected_minor and x.request_group_id=t.payment_group_key and x.pos_session_id=i.session_id and x.shift_id=i.shift_id and x.status='paid')
 or (select count(*) from public.rw_checkout_quote_lines x where x.tenant_id=p_tenant and x.branch_id=p_branch and x.request_id=p_request)<>jsonb_array_length(i.payload)
 or (select count(*) from public.order_items x where x.tenant_id=p_tenant and x.branch_id=p_branch and x.order_id=q.order_id)<>jsonb_array_length(i.payload)
 or (select count(*) from public.stock_movements x where x.tenant_id=p_tenant and x.branch_id=p_branch and x.ref_table='orders' and x.ref_id=q.order_id and x.movement_type='sale_deduction')<>jsonb_array_length(i.payload)
 or exists(select 1 from public.rw_checkout_quote_lines l where l.tenant_id=p_tenant and l.branch_id=p_branch and l.request_id=p_request and
 ((select count(*) from public.order_items x where x.tenant_id=p_tenant and x.branch_id=p_branch and x.order_id=q.order_id and x.product_id=l.product_id and x.quantity=l.base_quantity and x.unit_price*100=l.unit_minor and x.line_total*100=l.gross_minor)<>1
 or (select count(*) from public.stock_movements x where x.tenant_id=p_tenant and x.branch_id=p_branch and x.ref_table='orders' and x.ref_id=q.order_id and x.ingredient_id=l.ingredient_id and x.movement_type='sale_deduction' and x.quantity_delta=-l.base_quantity)<>1))
 then return review_result;end if;
 return jsonb_build_object('status','snapshot_paid','readOnly',true,'operatorReviewRequired',true,'requestId',p_request,'orderId',q.order_id,'paidMinor',i.expected_minor,'receivedMinor',i.received_minor,'changeMinor',t.change_minor);
end $status$;

revoke all on function app.rw_mobile_expired_trial_payment_evidence_v1(uuid,uuid,uuid,uuid,uuid) from public,anon,authenticated,service_role;
