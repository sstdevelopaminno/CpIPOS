\set ON_ERROR_STOP on
-- Run in same disposable DB immediately after pricing.test.sql; catalog fixtures rolled back.
create type public.order_type as enum ('dine_in','takeaway','delivery_manual');
create type public.stock_movement_type as enum ('sale_deduction','sale_void_restore');
alter table public.products add column metadata jsonb default '{}'::jsonb;
alter table public.ingredients add column quantity_on_hand numeric default 100;
create table public.order_items(id uuid primary key default gen_random_uuid(),tenant_id uuid,branch_id uuid,order_id uuid,product_id uuid,quantity numeric,unit_price numeric,line_total numeric,notes text,metadata jsonb);
create table public.orders(id uuid primary key,tenant_id uuid,branch_id uuid,shift_id uuid,order_no text,order_type public.order_type,channel text,table_id uuid,subtotal numeric,discount_amount numeric,gp_amount numeric,total_amount numeric,tax_total numeric,grand_total numeric,metadata jsonb,status text,created_by uuid);
create table public.table_qr_sessions(id uuid primary key,tenant_id uuid,branch_id uuid,table_id uuid,table_session_id uuid,status text,expires_at timestamptz);
create table public.table_bill_sessions(id uuid primary key,tenant_id uuid,branch_id uuid,table_id uuid,status text,closed_at timestamptz,order_id uuid,opened_by uuid,metadata jsonb);
create table public.dining_tables(id uuid primary key,tenant_id uuid,branch_id uuid,status text,is_active boolean);
create table public.shifts(id uuid primary key,tenant_id uuid,branch_id uuid,status text,opened_at timestamptz);
create table public.table_qr_orders(id uuid primary key,tenant_id uuid,branch_id uuid,table_id uuid,table_session_id uuid,qr_session_id uuid,order_id uuid,request_id text,item_count integer,subtotal numeric,payload jsonb,unique(qr_session_id,request_id));
create table public.tenant_tax_settings(tenant_id uuid,branch_id uuid,is_enabled boolean,settings jsonb);
create table public.tenant_pos_notification_settings(tenant_id uuid,branch_id uuid,table_qr_cashier_review_required boolean,table_qr_kitchen_auto_send_enabled boolean,table_qr_kitchen_auto_send_override text);
create table public.branch_inventory_settings(tenant_id uuid,branch_id uuid,allow_negative_stock boolean);
create table public.stock_movements(tenant_id uuid,branch_id uuid,ingredient_id uuid,movement_type public.stock_movement_type,quantity_delta numeric,reason text,ref_table text,ref_id uuid,created_by uuid,request_id text);
-- Use actual repository catalog price trigger and ingredient requirements;
-- the kitchen is a fixture outbox, not a claim of driver or physical UAT.
\ir ../../../supabase/migrations/20261105070127_native_validated_modifier_price_trigger_20261105.sql
\ir ../../../supabase/migrations/20261105070134_native_order_ingredient_requirements_20261105.sql
create trigger price_guard before insert or update of order_id,product_id,quantity,unit_price,line_total on public.order_items for each row execute function app.enforce_non_delivery_catalog_unit_price();
create table public.fixture_kitchen(event_key text primary key,order_id uuid,quantity numeric,unit_price numeric,notes text);
create table public.fixture_kitchen_batches(item_count integer);
create table public.fixture_kitchen_auto_send(enabled boolean);
insert into public.fixture_kitchen_auto_send values(true);
create function app.enqueue_kitchen_order(p_tenant_id uuid,p_branch_id uuid,p_order_id uuid,p_event_key text,p_action text,p_order_item_ids uuid[])
returns table(kitchen_ticket_id uuid,zone_id uuid,print_job_id uuid,queue_no integer,round_no integer)
language plpgsql as $$
begin
  insert into public.fixture_kitchen select p_event_key||':'||oi.id,p_order_id,coalesce((oi.metadata->>'kitchen_delta_quantity')::numeric,oi.quantity),oi.unit_price,oi.notes
    from public.order_items oi where oi.id=any(p_order_item_ids) and oi.tenant_id=p_tenant_id and oi.branch_id=p_branch_id and oi.order_id=p_order_id
    on conflict(event_key) do nothing;
  return query select gen_random_uuid(),gen_random_uuid(),gen_random_uuid(),1,1;
end;
$$;
create function app.fixture_kitchen_batch() returns trigger language plpgsql as $$
declare batch record;
begin
  insert into public.fixture_kitchen_batches select count(*) from new_rows;
  if (select enabled from public.fixture_kitchen_auto_send) then
    for batch in select tenant_id,branch_id,order_id,array_agg(id order by id) ids,md5(string_agg(id::text,',' order by id)) hash from new_rows group by 1,2,3 loop
      perform app.enqueue_kitchen_order(batch.tenant_id,batch.branch_id,batch.order_id,'order:'||batch.order_id::text||':items:'||batch.hash,'new',batch.ids);
    end loop;
  end if;
  return null;
end;
$$;
create trigger fixture_new_batch after insert on public.order_items referencing new table as new_rows for each statement execute function app.fixture_kitchen_batch();
\ir 20261225_pos118_qr_portion_transaction.sql
create role service_role;
alter table public.table_qr_orders add column review_status text, add column reviewed_by uuid, add column reviewed_at timestamptz, add column kitchen_submission_id uuid;
alter table public.orders add column paid_total numeric default 0, add column updated_at timestamptz default clock_timestamp();
alter table public.table_bill_sessions add column opened_at timestamptz default clock_timestamp();
\ir 20261225_pos118_qr_portion_rpc_contract.sql
\ir ../../../supabase/migrations/20260818053044_table_order_concurrency_payment_lock_hardening.sql
\ir 20261225_pos118_checkout_method_transaction.sql
create type public.payment_method as enum ('cash','bank_transfer');
create table public.payments(tenant_id uuid,branch_id uuid,order_id uuid,method public.payment_method,amount numeric,reference_no text,received_by uuid,request_group_id text);
alter table public.orders add column payment_completed_at timestamptz,add column payment_completed_by uuid;
-- A call here is a test failure: accounted portion sales must not deduct twice.
create function public.deduct_order_recipe_stock(uuid,uuid,uuid,text,uuid,text,text) returns void language plpgsql as $$
begin raise exception 'UNEXPECTED_SECOND_RECIPE_DEDUCTION'; end;
$$;
\ir pos118_qr_payment_baseline.fixture.sql
begin;
do $test$
declare
  t constant uuid := '81c69db0-930a-4312-9319-80fcf61b4449';
  b constant uuid := '98845064-c288-42ad-bf7c-80185e40c90b';
  p constant uuid := '3e1cb8af-4106-4922-8566-0f2f7637a35e';
  i constant uuid[] := array['e14a2fee-37ca-465f-82c7-686ec7b362c6','f17d5446-abdf-4ad2-a64e-c02c4df7acc2',
    '59072ed3-c403-4dc2-918c-c9731633945e','350d37d3-f17b-452d-965a-d6503901bcec','544ada52-15fb-492d-8ff2-2bd74fda6443',
    'a9611df7-dd38-45e0-a763-9ee9d1ab328b','2bb05d57-628a-4bb7-9e9e-69872dcef69a']::uuid[];
  g1 uuid:=gen_random_uuid(); g2 uuid:=gen_random_uuid(); opt uuid; ing uuid;
  f uuid; extra1 uuid; extra2 uuid; x jsonb; request jsonb; bad jsonb;
  n integer; a integer;
  tab uuid:=gen_random_uuid(); sess uuid:=gen_random_uuid(); qr uuid:=gen_random_uuid(); qr_other uuid:=gen_random_uuid(); actor uuid:=gen_random_uuid(); o uuid; result record; original jsonb;
  key text; expected_key text; plain uuid:=gen_random_uuid(); mixed jsonb; review_id uuid:=gen_random_uuid();
begin
  insert into products values(p,t,b,60,true,null);
  insert into ingredients select k,t,b,'เส้น '||ordinality::text,'gram' from unnest(i) with ordinality u(k,ordinality);
  insert into recipes select p,t,b,k,1,false from unnest(i) u(k);
  insert into product_modifier_groups values(g1,p,t,b,'POS118_NOODLE_FIRST','single',true,1,1,true),(g2,p,t,b,'POS118_NOODLE_EXTRA','multiple',false,0,7,true);
  foreach ing in array i loop
    opt:=gen_random_uuid();
    insert into product_modifier_options values(opt,g1,t,b,'POS118_FIRST:'||ing,0,true);
    insert into product_modifier_option_ingredients select opt,t,b,k,-1 from unnest(i) u(k) where k<>ing;
    if ing=i[1] then f:=opt; end if;
    for n in 1..23 loop
      opt:=gen_random_uuid();
      -- Deliberately nonuniform price: prove price comes from configured option, not hardcoded 10.
      insert into product_modifier_options values(opt,g2,t,b,'POS118_EXTRA:'||ing||':'||n,n*10+case when ing=i[2] then 2 else 0 end,true);
      insert into product_modifier_option_ingredients values(opt,t,b,ing,n);
      if ing=i[1] and n=1 then extra1:=opt; end if;
      if ing=i[2] and n=1 then extra2:=opt; end if;
    end loop;
  end loop;

  insert into table_bill_sessions(id,tenant_id,branch_id,table_id,status,closed_at,order_id,opened_by,metadata) values(sess,t,b,tab,'open',null,null,actor,'{}');
  insert into table_qr_sessions values(qr,t,b,tab,sess,'active',now()+interval '1 hour');
  insert into table_qr_sessions values(qr_other,t,gen_random_uuid(),tab,sess,'active',now()+interval '1 hour');
  insert into dining_tables values(tab,t,b,'occupied',true);
  insert into shifts values(gen_random_uuid(),t,b,'open',now());
  insert into tenant_tax_settings values(t,b,true,'{"lines":[{"rate_pct":7,"mode":"add_to_bill"}]}'::jsonb);
  insert into branch_inventory_settings values(t,b,false);
  insert into tenant_pos_notification_settings values(t,b,false,true,'inherit');
  original:=jsonb_build_array(jsonb_build_object('product_id',p,'quantity',2,'quoted_unit_price',82,'ingredient_portions',
    jsonb_build_array(jsonb_build_object('ingredient_id',i[1],'quantity',2),jsonb_build_object('ingredient_id',i[2],'quantity',1))));
  assert (public.pos118_quote_qr_portions(t,b,original)->0->>'unit_price')::numeric=82,'authoritative quote';
  insert into table_qr_orders(id,tenant_id,branch_id,table_id,table_session_id,qr_session_id,request_id,payload,review_status)
    values(review_id,t,b,tab,sess,qr,'pending-review',jsonb_build_object('portion_contract','pos118_v1','items',original),'pending_pos_review');
  begin
    perform public.pos118_accept_qr_portions_tx(qr,left('pos-qr-review-'||review_id::text||'-accept:kitchen-confirm:'||review_id::text,120),original,null,review_id,t,b,null);
    raise exception 'missing authenticated actor unexpectedly accepted';
  exception when others then if sqlerrm<>'POS118_PORTION_SCOPE_MISMATCH' then raise; end if; end;
  assert not has_function_privilege('anon','public.pos118_accept_qr_portions_tx(uuid,text,jsonb,text,uuid,uuid,uuid,uuid)','execute');
  assert not has_function_privilege('anon','public.pos118_set_payment_method_lock_tx(uuid,uuid,uuid,uuid,boolean,text)','execute');
  select * into strict result from public.pos118_submit_qr_portions_tx(qr,'request-one',original,null);
  o:=result.order_id;
  assert result.subtotal=164 and result.tax_total=11.48 and result.grand_total=175.48 and not result.duplicate_request,'two bowls with extras and tax';
  assert (select count(*) from order_items where order_id=o)=1,'one variant line';
  assert not has_function_privilege('anon','public.pos118_submit_qr_portions_tx(uuid,text,jsonb,text)','execute');
  update tenant_pos_notification_settings set table_qr_cashier_review_required=true;
  begin
    perform public.pos118_submit_qr_portions_tx(qr,'must-review',original,null);
    raise exception 'direct review bypass';
  exception when others then if sqlerrm<>'POS118_PORTION_REVIEW_REQUIRED' then raise; end if; end;
  update tenant_pos_notification_settings set table_qr_cashier_review_required=false;
  assert (select quantity_on_hand from ingredients where id=i[1])=96 and (select quantity_on_hand from ingredients where id=i[2])=98,'stock for two bowls';
  assert (select quantity_on_hand from ingredients where id=i[3])=100,'unselected stock unchanged';
  assert (select count(*) from fixture_kitchen where order_id=o and quantity=2 and unit_price=82)=1,'new kitchen snapshot';
  select oi.metadata->'native_selection'->>'cart_line_id' into key from order_items oi where oi.order_id=o;
  expected_key:='pos118-choice:'||encode(sha256(convert_to('["'||p::text||'","regular",["'||f::text||'","'||extra1::text||'","'||extra2::text||'"],"เส้น 1 x2, เส้น 2"]','UTF8')),'hex');
  assert key=expected_key,'cashier identity matches';
  select * into strict result from public.pos118_submit_qr_portions_tx(qr,'request-one',original,null);
  assert result.duplicate_request and (select count(*) from fixture_kitchen where order_id=o)=1,'idempotent replay';
  begin
    perform app.submit_pos118_qr_portion_order_draft_tx(qr,'request-one',jsonb_set(original,'{0,quantity}','1'),null);
    raise exception 'TEST_SHOULD_REJECT';
  exception when others then if sqlerrm<>'POS118_PORTION_REQUEST_CONFLICT' then raise; end if; end;
  select * into strict result from app.submit_pos118_qr_portion_order_draft_tx(qr,'request-two',original,null);
  assert result.subtotal=328 and (select quantity from order_items where order_id=o)=4,'repeat legitimate add merges canonical line';
  select * into strict result from app.submit_pos118_qr_portion_order_draft_tx(qr,'request-three',original,null);
  assert result.subtotal=492 and (select quantity from order_items where order_id=o)=6,'same delta in distinct request';
  assert (select count(*) from fixture_kitchen where order_id=o and quantity=2)=3,'all three kitchen events exactly once';
  assert (select quantity_on_hand from ingredients where id=i[1])=88 and (select quantity_on_hand from ingredients where id=i[2])=94,'append stock reconciliation';
  begin
    perform app.submit_pos118_qr_portion_order_draft_tx(qr,'bad-price',jsonb_set(original,'{0,quoted_unit_price}','60'),null);
    raise exception 'TEST_SHOULD_REJECT';
  exception when others then if sqlerrm<>'POS118_PORTION_PRICE_CHANGED' then raise; end if; end;
  begin
    perform app.submit_pos118_qr_portion_order_draft_tx(qr_other,'wrong-branch',original,null);
    raise exception 'TEST_SHOULD_REJECT';
  exception when others then if sqlerrm<>'POS118_PORTION_SCOPE_MISMATCH' then raise; end if; end;
  update ingredients set quantity_on_hand=0 where id=i[1];
  begin
    perform public.pos118_accept_qr_portions_tx(qr,left('pos-qr-review-'||review_id::text||'-accept:kitchen-confirm:'||review_id::text,120),original,null,review_id,t,b,actor);
    raise exception 'TEST_SHOULD_REJECT';
  exception when others then if sqlerrm not like 'INSUFFICIENT_STOCK:%' then raise; end if; end;
  assert (select quantity from order_items where order_id=o)=6 and (select count(*) from fixture_kitchen where order_id=o)=3 and
    (select count(*) from table_qr_orders where order_id=o)=3,'rollback after kitchen event and stock failure';
  assert (select review_status='pending_pos_review' and order_id is null and kitchen_submission_id is null from table_qr_orders where id=review_id),'failed stock commit leaves review pending';
  update table_bill_sessions set status='pending_payment' where id=sess;
  begin
    perform app.submit_pos118_qr_portion_order_draft_tx(qr,'while-paying',original,null);
    raise exception 'TEST_SHOULD_REJECT';
  exception when others then if sqlerrm<>'TABLE_SESSION_CLOSED' then raise; end if; end;
  assert not has_function_privilege('anon','app.submit_pos118_qr_portion_order_draft_tx(uuid,text,jsonb,text,boolean)','execute'),'not public';
  -- Reopen test session only (synthetic fixture) to test a mixed basket.
  update table_bill_sessions set status='ordering' where id=sess;
  update ingredients set quantity_on_hand=88 where id=i[1];
  insert into products values(plain,t,b,25,true,null);
  mixed:=jsonb_build_array(
    jsonb_build_object('product_id',plain,'quantity',1,'quoted_unit_price',25),
    jsonb_build_object('product_id',p,'quantity',1,'quoted_unit_price',60,'ingredient_portions',
      jsonb_build_array(jsonb_build_object('ingredient_id',i[3],'quantity',1))));
  update public.fixture_kitchen_auto_send set enabled=false;
  select * into strict result from app.submit_pos118_qr_portion_order_draft_tx(qr,'mixed-basket',mixed,null);
  assert result.subtotal=577 and result.grand_total=617.39,'mixed plain + another noodle variant';
  assert (select count(*) from order_items where order_id=o)=3,'separate variant lines';
  assert (select count(*) from fixture_kitchen_batches where item_count=2)=1,'one insert batch for both new lines';
  assert (select count(*) from fixture_kitchen where order_id=o)=5,'staff confirmation routes both new lines with auto-send off';
  assert (select quantity_on_hand from ingredients where id=i[3])=99,'new variant stock';
  select * into strict result from public.pos118_accept_qr_portions_tx(qr,left('pos-qr-review-'||review_id::text||'-accept:kitchen-confirm:'||review_id::text,120),original,null,review_id,t,b,actor);
  assert result.order_id=o and result.duplicate_request=false and result.review_status='accepted','pending review can commit atomically';
  assert (select review_status='accepted' and order_id=o and kitchen_submission_id=result.submission_id and reviewed_by=actor from table_qr_orders where id=review_id),'terminal review, actor and order committed together';
  select * into strict result from public.pos118_accept_qr_portions_tx(qr,left('pos-qr-review-'||review_id::text||'-accept:kitchen-confirm:'||review_id::text,120),original,null,review_id,t,b,actor);
  assert result.duplicate_request=true and result.review_status='accepted','review retry idempotent';
  begin
    perform public.pos118_accept_qr_portions_tx(qr,left('pos-qr-review-'||review_id::text||'-accept:kitchen-confirm:'||review_id::text,120),jsonb_set(original,'{0,quantity}','1'),null,review_id,t,b,actor);
    raise exception 'changed terminal review accepted';
  exception when others then if sqlerrm<>'POS118_PORTION_REVIEW_CHANGED' then raise; end if; end;
  perform public.pos118_set_payment_method_lock_tx(t,b,tab,o,true,'bank_transfer');
  assert (select metadata->'pos118_qr_checkout'->>'method' from table_bill_sessions where id=sess)='bank_transfer';
  assert (select metadata->'pos118_qr_checkout'->>'lock_revision'=metadata->>'payment_lock_updated_at' from table_bill_sessions where id=sess);
  perform public.pos118_set_payment_method_lock_tx(t,b,tab,o,true,'cash');
  assert (select metadata->'pos118_qr_checkout'->>'method' from table_bill_sessions where id=sess)='cash';
  perform public.set_table_payment_lock_tx(t,b,tab,o,false);
  assert (select status from table_bill_sessions where id=sess)='ordering';
  begin
    perform public.pos118_set_payment_method_lock_tx(t,gen_random_uuid(),tab,o,true,'bank_transfer');
    raise exception 'cross-branch payment marker accepted';
  exception when others then if sqlerrm not like '%POS118_CHECKOUT_SCOPE_MISMATCH%' then raise; end if; end;
  select jsonb_build_array(jsonb_build_object('method','bank_transfer','amount',grand_total)) into bad from orders where id=o;
  select count(*) into a from stock_movements where ref_id=o;
  begin
    perform app.complete_pos_payment_tx(t,b,o,actor,jsonb_build_array(jsonb_build_object('method','cash','amount',1)),'wrong-total');
    raise exception 'invalid payment accepted';
  exception when others then if sqlerrm<>'PAYMENT_TOTAL_MISMATCH' then raise; end if; end;
  select * into result from app.complete_pos_payment_tx(t,b,o,actor,bad,'payment-once');
  assert result.order_status='completed' and not result.duplicate_request,'exact payment';
  assert (select count(*) from stock_movements where ref_id=o)=a,'payment does not deduct twice';
  select * into result from app.complete_pos_payment_tx(t,b,o,actor,bad,'payment-once');
  assert result.duplicate_request and (select count(*) from payments where order_id=o)=1,'payment retry does not duplicate';
  raise notice 'PASS: QR draft atomic prices, tax, native line identity, kitchen outbox, repeat requests, stock rollback, payment freeze, scope and mixed-basket batching';
end
$test$;
rollback;
