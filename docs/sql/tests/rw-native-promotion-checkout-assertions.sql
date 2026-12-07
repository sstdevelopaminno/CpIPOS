\set ON_ERROR_STOP on
begin;
create table public.mobile_members(id uuid primary key,tenant_id uuid not null,branch_id uuid not null,name text not null,phone text,status text not null,deleted_at timestamptz);
alter table public.mobile_members enable row level security;
grant select,update on public.mobile_members to service_role;
insert into public.mobile_members values
 ('00000000-0000-0000-0000-000000000c01','00000000-0000-0000-0000-000000000001','00000000-0000-0000-0000-000000000011','Synthetic VIP','000-000-1234','active',null),
 ('00000000-0000-0000-0000-000000000c02','00000000-0000-0000-0000-000000000002','00000000-0000-0000-0000-000000000012','Synthetic VIP','000-000-1234','active',null),
 ('00000000-0000-0000-0000-000000000c03','00000000-0000-0000-0000-000000000001','00000000-0000-0000-0000-000000000011','Synthetic VIP','000-000-1234','inactive',null);
\ir ../rw-native-promotion-checkout-fixture.sql
alter table public.rw_live_branch_release add column if not exists catalog_enabled boolean not null default false;
update public.rw_live_branch_release set catalog_enabled=true where tenant_id='00000000-0000-0000-0000-000000000001' and branch_id='00000000-0000-0000-0000-000000000011';
update public.products set price=25,metadata='{"rw_price_tiers_v1":[{"minBaseUnits":6,"unitPriceSatang":2300},{"minBaseUnits":24,"unitPriceSatang":2200},{"minBaseUnits":48,"unitPriceSatang":2050}],"rw_wholesale_price":23,"rw_wholesale_min_pieces":6,"rw_pack_pieces":6,"rw_carton_pieces":24}',updated_at='2026-12-05T00:00:00Z' where id='00000000-0000-0000-0000-000000000041';
update public.ingredients set quantity_on_hand=60 where id='00000000-0000-0000-0000-000000000051';
update public.tenant_tax_settings set is_enabled=true,settings='{"lines":[{"is_active":true,"label":"VAT","mode":"add_to_bill","rate_pct":7}]}',updated_at='2026-12-05T00:00:00Z' where id='00000000-0000-0000-0000-0000000009a1';
set local role service_role;
do $config$
declare t uuid:='00000000-0000-0000-0000-000000000001';b uuid:='00000000-0000-0000-0000-000000000011';a uuid:='00000000-0000-0000-0000-000000000031'; x jsonb;
begin
 perform public.rw_promotion_config_save_candidate(t,b,a,0,'[{"id":"vip","name":"VIP"}]','[{"memberId":"00000000-0000-0000-0000-000000000c01","groupId":"vip"}]',
 '[{"id":"bulk","productId":"00000000-0000-0000-0000-000000000041","groupId":null,"mode":"wholesale","minimumBaseUnits":24,"priority":100,"startsAt":"2020-01-01T00:00:00Z","endsAt":"2099-01-01T00:00:00Z","benefit":{"kind":"percent","bps":500}},{"id":"vip","productId":"00000000-0000-0000-0000-000000000041","groupId":"vip","mode":"wholesale","minimumBaseUnits":24,"priority":200,"startsAt":"2020-01-01T00:00:00Z","endsAt":"2099-01-01T00:00:00Z","benefit":{"kind":"unit_price","unitMinor":1950}}]');
 x:=public.rw_promotion_member_search_candidate(t,b,a,'name','Synthetic');
 if x<>'[{"id":"00000000-0000-0000-0000-000000000c01","name":"Synthetic VIP","phoneLast4":"1234"}]'::jsonb or public.rw_promotion_member_search_candidate(t,b,a,'phone','0000001234')<>x or public.rw_promotion_member_search_candidate(t,b,a,'name','%_')<>'[]'::jsonb then raise exception 'RW_MEMBER_SEARCH_SCOPE';end if;
end $config$;
reset role;
do $test$
declare t uuid:='00000000-0000-0000-0000-000000000001';b uuid:='00000000-0000-0000-0000-000000000011';a uuid:='00000000-0000-0000-0000-000000000031';s uuid:='00000000-0000-0000-0000-000000000992';req uuid:='00000000-0000-0000-0000-000000000c11';tax uuid:='00000000-0000-0000-0000-0000000009a1';member uuid:='00000000-0000-0000-0000-000000000c01';rev text:='2026-12-05T00:00:00Z';lines jsonb:='[{"product_id":"00000000-0000-0000-0000-000000000041","unit":"carton","quantity":2,"revision":"2026-12-05T00:00:00Z"}]';x jsonb;oid uuid;history jsonb;digest text;
begin
 if has_function_privilege('service_role','app.rw_register_promotion_intent_fixture(uuid,uuid,uuid,uuid,uuid,jsonb,bigint,bigint,text,uuid,text,uuid,integer)','execute') or has_function_privilege('authenticated','public.rw_promotion_member_search_candidate(uuid,uuid,uuid,text,text)','execute') then raise exception 'RW_PROMO_PRIVILEGE_LEAK';end if;
 if not(app.rw_promotion_line_fixture((select promotions from public.rw_promotion_config_candidate where tenant_id=t and branch_id=b),'00000000-0000-0000-0000-000000000041',null,'wholesale',48,2050,clock_timestamp()) @> '{"rule":{"id":"bulk"},"discountMinor":4920}') then raise exception 'RW_PROMOTION_PERCENT_PARITY';end if;
 if not(app.rw_promotion_fiscal_fixture('[{"id":"a","gross":98400,"discount":4920}]',700,tax,rev) @> '{"subtotalMinor":98400,"discountMinor":4920,"vatMinor":6544,"grandTotalMinor":100024}') then raise exception 'RW_PROMOTION_VAT_PARITY';end if;
 perform app.rw_register_promotion_intent_fixture(t,b,a,s,req,lines,100152,105000,'wholesale',tax,rev,member,1);
 begin perform app.rw_register_promotion_intent_fixture(t,b,a,s,req,lines,100152,105000,'wholesale',tax,rev,null,1);raise exception 'EXPECTED_FAILURE';exception when others then if sqlerrm<>'RW_PROMOTION_INTENT_CONFLICT' then raise;end if;end;
 begin update public.mobile_members set status='inactive' where id=member;perform public.rw_checkout_cash_v1(t,b,a,s,req,lines,100152,105000,'wholesale',tax,rev);raise exception 'EXPECTED_FAILURE';exception when others then if sqlerrm<>'RW_PROMOTION_MEMBER_DENIED' then raise;end if;end;
 begin update public.rw_promotion_config_candidate set revision=2 where tenant_id=t and branch_id=b;perform public.rw_checkout_cash_v1(t,b,a,s,req,lines,100152,105000,'wholesale',tax,rev);raise exception 'EXPECTED_FAILURE';exception when others then if sqlerrm<>'RW_PROMOTION_CONFLICT' then raise;end if;end;
 begin perform public.rw_checkout_cash_v1(t,b,a,s,req,lines,105288,110000,'wholesale',tax,rev);raise exception 'EXPECTED_FAILURE';exception when others then if sqlerrm<>'RW_LIVE_QUOTE_CONFLICT' then raise;end if;end;
 begin update public.rw_promotion_config_candidate set promotions=jsonb_set(promotions,'{1,benefit,unitMinor}','1000') where tenant_id=t and branch_id=b;perform public.rw_checkout_cash_v1(t,b,a,s,req,lines,100152,105000,'wholesale',tax,rev);raise exception 'EXPECTED_FAILURE';exception when others then if sqlerrm<>'RW_PROMOTION_DISCOUNT_LIMIT' then raise;end if;end;
 if exists(select 1 from public.rw_checkout_quotes where request_id=req) or exists(select 1 from public.orders where request_id='rw-live:'||req::text) or (select quantity_on_hand from public.ingredients where id='00000000-0000-0000-0000-000000000051')<>60 then raise exception 'RW_PROMOTION_REJECTION_SIDE_EFFECT';end if;
 x:=public.rw_checkout_cash_v1(t,b,a,s,req,lines,100152,105000,'wholesale',tax,rev);oid:=(x->>'orderId')::uuid;
 if not(x @> '{"paidMinor":100152,"changeMinor":4848,"duplicate":false}') or not exists(select 1 from public.orders where id=oid and subtotal=984 and discount_amount=48 and tax_total=65.52 and grand_total=1001.52 and paid_total=1001.52 and status='completed') or (select count(*) from public.payments where order_id=oid and amount=1001.52)<>1 or (select count(*) from public.stock_movements where ref_id=oid and movement_type='sale_deduction' and quantity_delta=-48)<>1 or (select quantity_on_hand from public.ingredients where id='00000000-0000-0000-0000-000000000051')<>12 then raise exception 'RW_PROMOTION_NATIVE_TOTALS';end if;
 if not exists(select 1 from public.rw_checkout_quote_lines where request_id=req and base_quantity=48 and unit_minor=2050 and gross_minor=98400 and line_discount_minor=4800 and net_minor=93600 and vat_minor=6552 and payable_minor=100152) then raise exception 'RW_PROMOTION_FISCAL_LINES';end if;
 select jsonb_build_array(ps.context,ps.lines),ps.snapshot_hash into strict history,digest from app.rw_promotion_snapshot_fixture ps where ps.request_id=req;
 if not(history->0 @> '{"groupId":"vip","revision":1}') or not(history->1 @> '[{"rule":{"id":"vip","priority":200,"benefit":{"kind":"unit_price","unitMinor":1950}},"discountMinor":4800}]') then raise exception 'RW_PROMOTION_SNAPSHOT';end if;
 if public.rw_cash_reconcile_atomic_v1(t,b,a,s,req)->>'status'<>'snapshot_paid' then raise exception 'RW_PROMOTION_RECONCILE';end if;
 begin update app.rw_promotion_snapshot_fixture set snapshot_hash=repeat('0',64) where request_id=req;raise exception 'EXPECTED_FAILURE';exception when others then if sqlerrm<>'RW_PROMOTION_IMMUTABLE' then raise;end if;end;
 update public.mobile_members set status='inactive' where id=member;
 update public.rw_promotion_config_candidate set revision=2,promotions='[]',members='[]' where tenant_id=t and branch_id=b;
 update public.products set updated_at=clock_timestamp(),price=99,metadata='{}' where id='00000000-0000-0000-0000-000000000041';
 update public.tenant_tax_settings set is_enabled=false,updated_at=clock_timestamp() where id=tax;
 if not(public.rw_checkout_cash_v1(t,b,a,s,req,lines,100152,105000,'wholesale',tax,rev) @> '{"duplicate":true}') or public.rw_cash_reconcile_atomic_v1(t,b,a,s,req)->>'status'<>'snapshot_paid' or (select snapshot_hash from app.rw_promotion_snapshot_fixture where request_id=req)<>digest or (select quantity_on_hand from public.ingredients where id='00000000-0000-0000-0000-000000000051')<>12 or (select count(*) from public.payments where order_id=oid)<>1 then raise exception 'RW_PROMOTION_HISTORICAL_REPLAY';end if;
end $test$;
rollback;
select 'RW NATIVE PROMOTION CASH / MEMBER SEARCH / VAT AFTER DISCOUNT / STOCK / IMMUTABLE SNAPSHOT / HISTORICAL REPLAY PASSED (DISPOSABLE)';
