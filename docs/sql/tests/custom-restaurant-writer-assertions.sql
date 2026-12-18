do $$ begin
  if current_database()<>'custom_restaurant_test' then raise exception 'SYNTHETIC_DATABASE_REQUIRED'; end if;
  if has_function_privilege('authenticated','public.custom_restaurant_write_order_v1(uuid,uuid,uuid,uuid,uuid,uuid,text,text,integer,text,jsonb,jsonb)','EXECUTE') or
    has_function_privilege('authenticated','public.custom_restaurant_abandon_request_v1(uuid,uuid,uuid,uuid,text)','EXECUTE') or
    has_function_privilege('authenticated','public.custom_restaurant_move_table_v1(uuid,uuid,uuid,uuid,uuid,text,uuid)','EXECUTE') or
    has_table_privilege('authenticated','public.custom_restaurant_abandoned_requests','INSERT') or
    has_table_privilege('authenticated','public.custom_restaurant_order_state','UPDATE') or
    has_table_privilege('service_role','public.custom_restaurant_writer_release_guard','INSERT') then raise exception 'WRITER_PERMISSION_BOUNDARY'; end if;
end $$;
set role service_role;
do $$
declare
  t uuid:='00000000-0000-0000-0000-000000000001';
  b uuid:='00000000-0000-0000-0000-000000000011';
  sh uuid:='00000000-0000-0000-0000-000000000031';
  tb uuid:='00000000-0000-0000-0000-000000000041';
  actor uuid:='00000000-0000-0000-0000-000000000099';
  menu uuid:='00000000-0000-0000-0000-000000000061';
  noodle uuid:='00000000-0000-0000-0000-000000000021';
  wide uuid:='00000000-0000-0000-0000-000000000024';
  broth uuid:='00000000-0000-0000-0000-000000000025';
  line uuid:='00000000-0000-0000-0000-000000000101';
  oid uuid;
  input jsonb;
  financial jsonb:='{"subtotal":114,"discountAmount":0,"taxTotal":0,"grandTotal":114,"taxLines":[]}';
  quote jsonb;
  selection jsonb;
  result jsonb;
  prior jsonb;
  ticket_state jsonb;
  ticket_result jsonb;
  ticket_context jsonb;
  moved_row record;
  target_table uuid:='00000000-0000-0000-0000-000000000042';
begin
  selection:=jsonb_build_object('priceKind','normal','includedIngredientId',noodle,'extraPortions',jsonb_build_array(jsonb_build_object('ingredientId',wide,'quantity',1)));
  quote:=jsonb_build_object('basePriceSatang',5000,'extraPriceSatang',700,'unitPriceSatang',5700,'includedIngredientId',noodle,'priceKind','normal',
    'portions',jsonb_build_array(
      jsonb_build_object('ingredientId',noodle,'name','noodle','portionCount',1,'recipeQuantityPerPortion',1,'extraPriceSatang',500,'configRevision',4),
      jsonb_build_object('ingredientId',wide,'name','wide noodles','portionCount',1,'recipeQuantityPerPortion',2,'extraPriceSatang',700,'configRevision',1)));
  input:=jsonb_build_array(jsonb_build_object('cartLineId',line,'productId',menu,'quantity',2,'note','no veg','selection',selection,'expectedQuote',quote));
  result:=public.custom_restaurant_write_order_v1(t,b,sh,actor,null,tb,'dine_in','test-new-001',0,'DIN-TEST-1',input,financial);
  oid:=(result->>'orderId')::uuid;
  if (result->>'revision')::integer<>1 or (result->>'totalAmount')::numeric<>114 or
     (select quantity_on_hand from ingredients where id=noodle)<>98 or (select quantity_on_hand from ingredients where id=wide)<>96 or
     (select quantity_on_hand from ingredients where id=broth)<>94 or
     not exists(select 1 from public.table_bill_sessions where table_id=tb and order_id=oid and status='ordering') or
     exists(select 1 from public.kitchen_tickets where order_id=oid)
    then raise exception 'CUSTOM_CREATE_INVARIANT_FAILED'; end if;
  if (public.custom_restaurant_food_ticket_state(t,b,sh,oid)->'items'->0->'choice'->>'unitPriceSatang')::numeric<>5700 then
    raise exception 'PERSISTED_FOOD_CHOICE_MISSING'; end if;
  if (public.custom_restaurant_read_order_v1(t,b,sh,actor,oid,null)->>'revision')::integer<>1 or
     (public.custom_restaurant_read_order_v1(t,b,sh,actor,null,'test-new-001')->>'orderId') is distinct from oid::text or
     public.custom_restaurant_read_order_v1(t,b,sh,'00000000-0000-0000-0000-000000000098',null,'test-new-001') is not null or
     public.custom_restaurant_read_order_v1(t,'00000000-0000-0000-0000-000000000012',sh,actor,oid,null) is not null
    then raise exception 'CUSTOM_RESTORE_SCOPE_FAILED'; end if;
  prior:=public.custom_restaurant_write_order_v1(t,b,sh,actor,null,tb,'dine_in','test-new-001',0,'DIN-TEST-1',input,financial);
  if prior->>'orderId'<>oid::text or prior->>'duplicate'<>'true' or (select quantity_on_hand from ingredients where id=noodle)<>98 then
    raise exception 'CUSTOM_REPLAY_DEDUCTED'; end if;
  begin
    perform public.custom_restaurant_write_order_v1(t,b,sh,actor,null,tb,'dine_in','test-new-001',0,'DIN-TEST-1',input,'{"subtotal":0}');
    raise exception 'REUSED_REQUEST_ACCEPTED';
  exception when raise_exception then if SQLERRM<>'RESTAURANT_REQUEST_CONFLICT' then raise; end if; end;
  -- The committed request must be recovered rather than abandoned; a
  -- rejected request is fenced under the same lock, even if its POST arrives later.
  if public.custom_restaurant_abandon_request_v1(t,b,sh,actor,'test-new-001')<>'committed'
    or public.custom_restaurant_abandon_request_v1(t,b,sh,actor,'rejected-no-commit')<>'abandoned'
    or public.custom_restaurant_abandon_request_v1(t,b,sh,actor,'rejected-no-commit')<>'abandoned'
    then raise exception 'CUSTOM_ABANDON_OUTCOME_FAILED'; end if;
  begin
    perform public.custom_restaurant_abandon_request_v1(t,b,sh,'00000000-0000-0000-0000-000000000098','test-new-001');
    raise exception 'CROSS_ACTOR_ABANDON_ACCEPTED';
  exception when raise_exception then if SQLERRM<>'RESTAURANT_REQUEST_CONFLICT' then raise; end if; end;
  begin
    perform public.custom_restaurant_abandon_request_v1(t,'00000000-0000-0000-0000-000000000012',sh,actor,'test-new-001');
    raise exception 'CROSS_BRANCH_ABANDON_ACCEPTED';
  exception when raise_exception then if SQLERRM<>'RESTAURANT_WRITER_NOT_AUTHORIZED' then raise; end if; end;
  begin
    perform public.custom_restaurant_write_order_v1(t,b,sh,actor,null,tb,'dine_in','rejected-no-commit',0,'DIN-REJECT',input,financial);
    raise exception 'ABANDONED_DELAYED_WRITE_ACCEPTED';
  exception when raise_exception then if SQLERRM<>'RESTAURANT_REQUEST_ABANDONED' then raise; end if; end;
  begin
    update public.order_items set quantity=3 where id=line;
    raise exception 'LEGACY_EDIT_ACCEPTED';
  exception when raise_exception then if SQLERRM<>'RESTAURANT_LEGACY_WRITE_DENIED' then raise; end if; end;
  begin
    update public.orders set subtotal=1 where id=oid;
    raise exception 'LEGACY_TOTAL_EDIT_ACCEPTED';
  exception when raise_exception then if SQLERRM<>'RESTAURANT_LEGACY_ORDER_WRITE_DENIED' then raise; end if; end;
  -- Increasing or decreasing quantity uses stored price and recipe data even
  -- after the menu owner changes a configured ingredient's extra price.
  update public.custom_restaurant_ingredient_choices set extra_price_satang=900,revision=2 where ingredient_id=wide;
  input:=jsonb_set(input,'{0,quantity}','3');
  financial:='{"subtotal":171,"discountAmount":0,"taxTotal":0,"grandTotal":171,"taxLines":[]}';
  result:=public.custom_restaurant_write_order_v1(t,b,sh,actor,oid,tb,'dine_in','test-edit-001',1,null,input,financial);
  if (result->>'revision')::int<>2 or (select quantity_on_hand from ingredients where id=noodle)<>97 or
    (select quantity_on_hand from ingredients where id=wide)<>94 or (select quantity_on_hand from ingredients where id=broth)<>91 then
    raise exception 'CUSTOM_QUANTITY_INCREASE_FAILED'; end if;
  begin
    perform public.custom_restaurant_write_order_v1(t,b,sh,actor,oid,tb,'dine_in','test-stale-001',1,null,input,financial);
    raise exception 'STALE_REVISION_ACCEPTED';
  exception when raise_exception then if SQLERRM<>'RESTAURANT_REVISION_CONFLICT' then raise; end if; end;
  input:=jsonb_set(input,'{0,quantity}','1');
  financial:='{"subtotal":57,"discountAmount":0,"taxTotal":0,"grandTotal":57,"taxLines":[]}';
  result:=public.custom_restaurant_write_order_v1(t,b,sh,actor,oid,tb,'dine_in','test-edit-002',2,null,input,financial);
  if (result->>'revision')::int<>3 or (select quantity_on_hand from ingredients where id=noodle)<>99 or
    (select quantity_on_hand from ingredients where id=wide)<>98 or (select quantity_on_hand from ingredients where id=broth)<>97 then
    raise exception 'CUSTOM_QUANTITY_DECREASE_FAILED'; end if;
  -- A changed selection must be newly quoted; special + two extra same
  -- noodles: 60+2*5, no deduction of the unselected wide noodles.
  selection:=jsonb_build_object('priceKind','special','includedIngredientId',noodle,'extraPortions',
    jsonb_build_array(jsonb_build_object('ingredientId',noodle,'quantity',2)));
  quote:=jsonb_build_object('basePriceSatang',6000,'extraPriceSatang',1000,'unitPriceSatang',7000,'includedIngredientId',noodle,'priceKind','special',
    'portions',jsonb_build_array(jsonb_build_object('ingredientId',noodle,'name','noodle','portionCount',3,'recipeQuantityPerPortion',1,'extraPriceSatang',500,'configRevision',4)));
  input:=jsonb_set(jsonb_set(input,'{0,selection}',selection),'{0,expectedQuote}',quote);
  financial:='{"subtotal":70,"discountAmount":0,"taxTotal":0,"grandTotal":70,"taxLines":[]}';
  begin
    perform public.custom_restaurant_write_order_v1(t,b,sh,actor,oid,tb,'dine_in','test-tamper-001',3,null,
      jsonb_set(input,'{0,expectedQuote,unitPriceSatang}','1'),financial);
    raise exception 'FORGED_QUOTE_ACCEPTED';
  exception when raise_exception then if SQLERRM<>'RESTAURANT_QUOTE_CHANGED' then raise; end if; end;
  result:=public.custom_restaurant_write_order_v1(t,b,sh,actor,oid,tb,'dine_in','test-edit-003',3,null,input,financial);
  if (result->>'revision')::int<>4 or (select quantity_on_hand from ingredients where id=noodle)<>97 or
    (select quantity_on_hand from ingredients where id=wide)<>100 or (select quantity_on_hand from ingredients where id=broth)<>97 then
    raise exception 'CUSTOM_SELECTION_CHANGE_FAILED'; end if;
  begin
    perform public.custom_restaurant_write_order_v1(t,b,sh,actor,oid,tb,'dine_in','test-outofstock-001',4,null,
      jsonb_set(input,'{0,quantity}','999'),'{"subtotal":69930,"grandTotal":69930,"discountAmount":0,"taxTotal":0,"taxLines":[]}');
    raise exception 'INSUFFICIENT_STOCK_ACCEPTED';
  exception when raise_exception then if SQLERRM not like 'RESTAURANT_INSUFFICIENT_STOCK:%' then raise; end if; end;
  if (select quantity from order_items where id=line)<>1 or (select revision from public.custom_restaurant_order_state where order_id=oid)<>4 or
    (select quantity_on_hand from ingredients where id=noodle)<>97 then raise exception 'FAILED_WRITE_NOT_ROLLED_BACK'; end if;
  -- Only the scoped move adapter may change a registered bill's table. It
  -- retains existing destination checks and invalidates stale payment revisions.
  begin
    update public.orders set table_id=target_table where id=oid;
    raise exception 'LEGACY_MOVE_ACCEPTED';
  exception when raise_exception then if SQLERRM<>'RESTAURANT_LEGACY_ORDER_WRITE_DENIED' then raise; end if; end;
  begin
    perform * from public.custom_restaurant_move_table_v1(t,b,actor,tb,'00000000-0000-0000-0000-000000000043',null,sh);
    raise exception 'OCCUPIED_MOVE_ACCEPTED';
  exception when raise_exception then if SQLERRM<>'TARGET_TABLE_OCCUPIED' then raise; end if; end;
  select * into moved_row from public.custom_restaurant_move_table_v1(t,b,actor,tb,target_table,'synthetic move',sh);
  if not moved_row.moved or moved_row.order_id<>oid or
    not exists(select 1 from public.orders o where o.id=oid and o.table_id=target_table and (o.metadata->>'custom_restaurant_revision')::int=5)
    or not exists(select 1 from public.custom_restaurant_order_state s where s.order_id=oid and s.revision=5 and s.writer_txid is null)
    or not exists(select 1 from public.table_bill_sessions s where s.order_id=oid and s.table_id=target_table)
    or (select quantity_on_hand from public.ingredients where id=noodle)<>97 then raise exception 'CUSTOM_MOVE_INVARIANT_FAILED'; end if;
  begin
    perform public.custom_restaurant_write_order_v1(t,b,sh,actor,oid,target_table,'dine_in','test-pre-move-stale',4,null,input,financial);
    raise exception 'PRE_MOVE_REVISION_ACCEPTED';
  exception when raise_exception then if SQLERRM<>'RESTAURANT_REVISION_CONFLICT' then raise; end if; end;
  select * into moved_row from public.custom_restaurant_move_table_v1(t,b,actor,target_table,tb,'synthetic move back',sh);
  if not moved_row.moved or (select revision from public.custom_restaurant_order_state where order_id=oid)<>6 then
    raise exception 'CUSTOM_MOVE_BACK_FAILED'; end if;
  -- Cancel the net remaining deductions; previous decrements/restorations must
  -- not be returned twice. No kitchen ticket or food print is manufactured.
  perform * from app.void_order_and_restore_stock_tx(t,b,oid,actor,'synthetic void',false);
  if (select quantity_on_hand from ingredients where id=noodle)<>100 or (select quantity_on_hand from ingredients where id=wide)<>100 or
    (select quantity_on_hand from ingredients where id=broth)<>100 or exists(select 1 from public.kitchen_tickets where order_id=oid)
    then raise exception 'CUSTOM_VOID_NET_STOCK_FAILED'; end if;
  perform * from app.void_order_and_restore_stock_tx(t,b,oid,actor,'synthetic retry',false);
  if (select quantity_on_hand from ingredients where id=noodle)<>100 then raise exception 'DUPLICATE_VOID_RESTORED_STOCK'; end if;
  -- Takeaway uses the same writer, without table locks or kitchen dispatch.
  input:=jsonb_set(input,'{0,cartLineId}','"00000000-0000-0000-0000-000000000102"');
  result:=public.custom_restaurant_write_order_v1(t,b,sh,actor,null,null,'takeaway','test-takeaway-001',0,null,input,financial);
  oid:=(result->>'orderId')::uuid;
  if (select quantity_on_hand from ingredients where id=noodle)<>97 or exists(select 1 from public.kitchen_tickets where order_id=oid) then raise exception 'TAKEAWAY_WRITER_FAILED'; end if;
  begin
    perform public.custom_restaurant_write_order_v1(t,'00000000-0000-0000-0000-000000000012',sh,actor,null,null,'takeaway','test-denied-001',0,'TKO-TEST-2',input,financial);
    raise exception 'CROSS_BRANCH_ACCEPTED';
  exception when raise_exception then if SQLERRM<>'RESTAURANT_WRITER_NOT_AUTHORIZED' then raise; end if; end;
  -- Pending or already-sent food must not silently disappear on full void.
  ticket_state:=public.custom_restaurant_food_ticket_state(t,b,sh,oid);
  ticket_context:=jsonb_build_object('orderNo',ticket_state->'orderNo','orderType',ticket_state->'orderType','tableName',ticket_state->'tableName');
  ticket_result:=public.custom_restaurant_confirm_food_ticket(t,b,sh,oid,actor,0,ticket_state->'items',ticket_context,
    '00000000-0000-0000-0000-000000000081',80,'food','<html>food</html>');
  begin
    perform * from app.void_order_and_restore_stock_tx(t,b,oid,actor,'synthetic pending food',false);
    raise exception 'PENDING_FOOD_VOID_ALLOWED';
  exception when raise_exception then if SQLERRM<>'RESTAURANT_FOOD_CANCEL_CONFIRM_REQUIRED' then raise; end if; end;
  update public.print_jobs set status='printed' where id=(ticket_result->>'jobId')::uuid;
  begin
    perform * from app.void_order_and_restore_stock_tx(t,b,oid,actor,'synthetic food sent',false);
    raise exception 'SENT_FOOD_VOID_ALLOWED';
  exception when raise_exception then if SQLERRM<>'RESTAURANT_FOOD_CANCEL_CONFIRM_REQUIRED' then raise; end if; end;
  result:=public.custom_restaurant_write_order_v1(t,b,sh,actor,oid,null,'takeaway','test-empty-001',1,null,'[]',
    '{"subtotal":0,"discountAmount":0,"taxTotal":0,"grandTotal":0,"taxLines":[]}');
  ticket_state:=public.custom_restaurant_food_ticket_state(t,b,sh,oid);
  ticket_result:=public.custom_restaurant_confirm_food_ticket(t,b,sh,oid,actor,1,ticket_state->'items',ticket_context,
    '00000000-0000-0000-0000-000000000081',80,'cancel food','<html>cancel food</html>');
  begin
    perform * from app.void_order_and_restore_stock_tx(t,b,oid,actor,'synthetic pending cancel',false);
    raise exception 'PENDING_FOOD_CANCEL_VOID_ALLOWED';
  exception when raise_exception then if SQLERRM<>'RESTAURANT_FOOD_CANCEL_CONFIRM_REQUIRED' then raise; end if; end;
  update public.print_jobs set status='printed' where id=(ticket_result->>'jobId')::uuid;
  perform * from app.void_order_and_restore_stock_tx(t,b,oid,actor,'synthetic completed cancel',false);
  if (select quantity_on_hand from ingredients where id=noodle)<>100 then raise exception 'FOOD_CANCEL_DOUBLE_RESTORE'; end if;
  -- Legacy non-CUSTOM order keeps original exact catalog price and KDS routing.
  insert into public.orders(id,tenant_id,branch_id,shift_id,order_type,status,order_no,channel)
    values('00000000-0000-0000-0000-000000000111',t,b,sh,'takeaway','queued','LEGACY-TEST','main');
  begin
    insert into public.order_items(id,tenant_id,branch_id,order_id,product_id,name,quantity,unit_price,line_total,notes,metadata)
      values(gen_random_uuid(),t,b,'00000000-0000-0000-0000-000000000111',menu,'noodle',1,1,1,'','{}');
    raise exception 'LEGACY_PRICE_GUARD_BYPASSED';
  exception when raise_exception then if SQLERRM not like 'UNTRUSTED_UNIT_PRICE:%' then raise; end if; end;
  begin
    insert into public.order_items(id,tenant_id,branch_id,order_id,product_id,name,quantity,unit_price,line_total,notes,metadata)
      values(gen_random_uuid(),t,b,'00000000-0000-0000-0000-000000000111',menu,'noodle',1,1,1,'',jsonb_build_object('custom_restaurant_choice',quote));
    raise exception 'FORGED_CUSTOM_MARKER_ACCEPTED';
  exception when raise_exception then if SQLERRM<>'RESTAURANT_UNREGISTERED_ITEM' then raise; end if; end;
  insert into public.order_items(id,tenant_id,branch_id,order_id,product_id,name,quantity,unit_price,line_total,notes,metadata)
    values(gen_random_uuid(),t,b,'00000000-0000-0000-0000-000000000111',menu,'noodle',1,50,50,'','{}');
  if not exists(select 1 from public.kitchen_tickets where order_id='00000000-0000-0000-0000-000000000111') then raise exception 'LEGACY_KDS_REGRESSION'; end if;
end $$;
reset role;
select 'CUSTOM RESTAURANT WRITER ASSERTIONS PASSED';
