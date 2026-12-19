do $$ begin
  if current_database()<>'custom_restaurant_test' then raise exception 'SYNTHETIC_DATABASE_REQUIRED'; end if;
  if has_function_privilege('authenticated','public.custom_restaurant_complete_payment_v1(uuid,uuid,uuid,uuid,jsonb,text,integer)','EXECUTE') or
    has_table_privilege('service_role','public.custom_restaurant_checkout_release_guard','INSERT') then raise exception 'CHECKOUT_PRIVILEGE_REGRESSION'; end if;
end $$;
set role service_role;
do $$
declare
  t uuid:='00000000-0000-0000-0000-000000000001';
  b uuid:='00000000-0000-0000-0000-000000000011';
  sh uuid:='00000000-0000-0000-0000-000000000031';
  actor uuid:='00000000-0000-0000-0000-000000000099';
  menu uuid:='00000000-0000-0000-0000-000000000061';
  noodle uuid:='00000000-0000-0000-0000-000000000021';
  line uuid:='00000000-0000-0000-0000-000000000114';
  oid uuid;
  result jsonb;
  state jsonb;
  ctx jsonb;
  item jsonb;
  quote jsonb;
  financial jsonb:='{"subtotal":50,"discountAmount":5,"taxTotal":0,"grandTotal":45,"taxLines":[],"member":{"id":"00000000-0000-0000-0000-000000000121","name":"Synthetic Member","phone":"0000000000","code":"test-member","points":3,"stamps":2}}';
  pay jsonb:='[{"method":"cash","amount":45}]';
  payment record;
  stock_before numeric;
begin
  select quantity_on_hand into stock_before from public.ingredients where id=noodle;
  quote:=jsonb_build_object('basePriceSatang',5000,'extraPriceSatang',0,'unitPriceSatang',5000,'priceKind','normal',
    'includedIngredientId',noodle,'portions',jsonb_build_array(jsonb_build_object('ingredientId',noodle,'name','noodle',
      'portionCount',1,'recipeQuantityPerPortion',1,'extraPriceSatang',500,'configRevision',4)));
  item:=jsonb_build_array(jsonb_build_object('cartLineId',line,'productId',menu,'quantity',1,'note','no veg','expectedQuote',quote,
    'selection',jsonb_build_object('priceKind','normal','includedIngredientId',noodle,'extraPortions','[]'::jsonb)));
  result:=public.custom_restaurant_write_order_v1(t,b,sh,actor,null,null,'takeaway','checkout-new-test',0,null,item,financial);
  oid:=(result->>'orderId')::uuid;
  if (result->>'totalAmount')::numeric<>45 or result->'member'->>'code'<>'test-member' or
    not exists(select 1 from public.order_items where order_id=oid and notes like '%noodle x 1%' and metadata->>'custom_restaurant_note'='no veg')
    then raise exception 'CHECKOUT_DISCOUNT_MEMBER_OR_RECEIPT_FAILED'; end if;
  begin
    perform * from public.custom_restaurant_complete_payment_v1(t,b,oid,actor,pay,'checkout-before-confirm',1);
    raise exception 'UNCONFIRMED_PAYMENT_ACCEPTED';
  exception when raise_exception then if SQLERRM<>'RESTAURANT_PREPARATION_CONFIRM_REQUIRED' then raise;end if;end;
  begin
    perform * from app.complete_pos_payment_tx(t,b,oid,actor,pay,'checkout-legacy-payment');
    raise exception 'LEGACY_PAYMENT_ACCEPTED';
  exception when raise_exception then if SQLERRM<>'RESTAURANT_CANONICAL_PAYMENT_REQUIRED' then raise;end if;end;
  state:=public.custom_restaurant_food_ticket_state(t,b,sh,oid);
  ctx:=jsonb_build_object('orderNo',state->'orderNo','orderType',state->'orderType','tableName',state->'tableName');
  result:=public.custom_restaurant_confirm_food_ticket(t,b,sh,oid,actor,0,state->'items',ctx,
    '00000000-0000-0000-0000-000000000081',80,'food','<html>food</html>');
  begin
    perform * from public.custom_restaurant_complete_payment_v1(t,b,oid,actor,pay,'checkout-stale-payment',2);
    raise exception 'STALE_PAYMENT_ACCEPTED';
  exception when raise_exception then if SQLERRM<>'RESTAURANT_PAYMENT_REVISION_CONFLICT' then raise;end if;end;
  begin
    perform * from public.custom_restaurant_complete_payment_v1(t,b,oid,actor,pay,'checkout-before-ack',1);
    raise exception 'UNPRINTED_PAYMENT_ACCEPTED';
  exception when raise_exception then if SQLERRM<>'RESTAURANT_PREPARATION_CONFIRM_REQUIRED' then raise;end if;end;
  update public.print_jobs set status='printed' where id=(result->>'jobId')::uuid;
  update public.tenant_feature_subscriptions set is_enabled=false
    where tenant_id=t and branch_id=b and feature_code='custom_restaurant_franchise';
  begin
    perform * from public.custom_restaurant_complete_payment_v1(t,b,oid,actor,pay,'checkout-revoked-grant',1);
    raise exception 'REVOKED_GRANT_PAYMENT_ACCEPTED';
  exception when raise_exception then if SQLERRM<>'RESTAURANT_CHECKOUT_NOT_AUTHORIZED' then raise;end if;end;
  if exists(select 1 from public.payments where order_id=oid) then raise exception 'REVOKED_GRANT_WROTE_PAYMENT'; end if;
  update public.tenant_feature_subscriptions set is_enabled=true
    where tenant_id=t and branch_id=b and feature_code='custom_restaurant_franchise';
  select * into payment from public.custom_restaurant_complete_payment_v1(t,b,oid,actor,pay,'checkout-first-payment',1);
  if payment.order_status<>'completed' or payment.total_paid<>45 or payment.duplicate_request or
    (select count(*) from public.payments where order_id=oid)<>1 or (select quantity_on_hand from public.ingredients where id=noodle)<>stock_before-1
    then raise exception 'CANONICAL_CHECKOUT_FAILED'; end if;
  select * into payment from public.custom_restaurant_complete_payment_v1(t,b,oid,actor,pay,'checkout-first-payment',1);
  if not payment.duplicate_request or (select count(*) from public.payments where order_id=oid)<>1 then raise exception 'CHECKOUT_DUPLICATE_PAYMENT';end if;
  begin
    perform * from public.custom_restaurant_complete_payment_v1(t,b,oid,actor,'[{"method":"bank_transfer","amount":45}]','checkout-replay-tender',1);
    raise exception 'DIFFERENT_TENDER_REPLAY_ACCEPTED';
  exception when raise_exception then if SQLERRM<>'RESTAURANT_PAYMENT_REPLAY_CONFLICT' then raise;end if;end;
end $$;
reset role;
select 'CUSTOM RESTAURANT CHECKOUT ASSERTIONS PASSED';
