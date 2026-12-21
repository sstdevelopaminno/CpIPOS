\set ON_ERROR_STOP on
-- Disposable synthetic records only; no real customer sales, payments or receipt jobs.
\ir pos118-menu-line-postgres.sql
\ir ../../ops/pos118-cashier-quote-schema-candidate.sql
do $$ begin
 if has_function_privilege('anon','public.pos118_cashier_menu_catalog_v1(uuid,uuid,text,text)','EXECUTE')
 or has_function_privilege('authenticated','public.pos118_cashier_line_quote_v1(uuid,uuid,text,text,integer,jsonb,bigint,bigint)','EXECUTE')
 then raise exception 'Quote privilege bypass'; end if;
end $$;
update public.tenant_pos_menu_policies set is_enabled=true;
set role service_role;
do $$
declare s uuid:='00000000-0000-0000-0000-000000000004'; p uuid:='00000000-0000-0000-0000-000000000032';
 c jsonb; q jsonb; ids uuid[];
 choices jsonb:='[{"ingredient_id":"00000000-0000-0000-0000-000000000012","quantity":1},{"ingredient_id":"00000000-0000-0000-0000-000000000007","quantity":2}]';
begin
 c:=public.pos118_cashier_menu_catalog_v1(s,'00000000-0000-0000-0000-000000000033','dine_in','regular');
 if c->>'selection_mode' is not null or (c->>'policy_revision')::integer<>0 or c->>'base_satang' is not null then raise exception 'Unconfigured not distinct'; end if;
 c:=public.pos118_cashier_menu_catalog_v1(s,p,'dine_in','regular');
 if c->>'selection_mode'<>'optional' or (c->>'base_satang')::integer<>5000 or jsonb_array_length(c->'choices')<>3 then raise exception 'Optional catalog incorrect %',c; end if;
 c:=public.pos118_cashier_menu_catalog_v1(s,p,'takeaway','special');
 if (c->>'base_satang')::integer<>6000 or jsonb_array_length(c->'choices')<>4 then raise exception 'Takeaway/special catalog wrong'; end if;
 select choice_ingredient_ids into ids from public.pos118_menu_choice_manage_v1(s,p,null,null,null);
 perform public.pos118_menu_choice_manage_v1(s,p,'none',ids,3);
 c:=public.pos118_cashier_menu_catalog_v1(s,p,'dine_in','regular');
 if c->>'selection_mode'<>'none' or jsonb_array_length(c->'choices')<>0 then raise exception 'None catalog wrong'; end if;
 q:=public.pos118_cashier_line_quote_v1(s,p,'dine_in','regular',2,'[]',5000,4);
 if (q->>'line_total_satang')::integer<>10000 or jsonb_array_length(q->'stock_requirements')<>1 then raise exception 'None quote wrong'; end if;
 perform public.pos118_menu_choice_manage_v1(s,p,'required',ids,4);
 q:=public.pos118_cashier_line_quote_v1(s,p,'dine_in','regular',2,choices,9400,5);
 if (q->>'line_total_satang')::integer<>18800 or jsonb_array_length(q->'stock_requirements')<>3 then raise exception 'Quote mismatch'; end if;
 begin
   perform public.pos118_cashier_line_quote_v1(s,p,'dine_in','regular',2,choices,9399,5);
   raise exception 'Stale value accepted';
 exception when others then if sqlerrm<>'POS118_PRICE_CHANGED' then raise; end if; end;
 begin
   perform public.pos118_cashier_menu_catalog_v1(s,'00000000-0000-0000-0000-000000000022','dine_in','regular');
   raise exception 'Foreign catalog accepted';
 exception when others then if sqlerrm<>'POS118_LINE_SCOPE_DENIED' then raise; end if; end;
end $$;
reset role;
update public.shifts set status='closed';
set role service_role;
do $$ begin
 begin
  perform public.pos118_cashier_menu_catalog_v1('00000000-0000-0000-0000-000000000004','00000000-0000-0000-0000-000000000032','dine_in','regular');
  raise exception 'Closed shift accepted';
 exception when others then if sqlerrm<>'POS118_LINE_SCOPE_DENIED' then raise; end if; end;
end $$;
reset role;
update public.shifts set status='open';
-- This deliberately model-only transaction demonstrates expected invariants against
-- disposable tables. It is NOT the production order, tender, tax, receipt or stock RPC.
begin;
create temporary table test_sale(id uuid primary key,quote jsonb not null,paid_satang bigint not null,receipt_satang bigint not null);
create temporary table test_stock(id uuid primary key,on_hand numeric not null check(on_hand>=0));
create temporary table test_ledger(sale_id uuid,ingredient_id uuid,quantity numeric,primary key(sale_id,ingredient_id));
insert into test_stock select id,quantity_on_hand from public.ingredients;
create function pg_temp.test_checkout(p_id uuid,p_unit bigint,p_paid bigint) returns jsonb language plpgsql as $$
declare plan jsonb; row record; existing record; v_total bigint; n integer;
begin
 plan:=public.pos118_cashier_line_quote_v1('00000000-0000-0000-0000-000000000004','00000000-0000-0000-0000-000000000032','dine_in','regular',2,
 '[{"ingredient_id":"00000000-0000-0000-0000-000000000012","quantity":1},{"ingredient_id":"00000000-0000-0000-0000-000000000007","quantity":2}]',p_unit,5);
 v_total:=(plan->>'line_total_satang')::bigint;
 if p_paid is distinct from v_total then raise exception 'TEST_PAYMENT_MISMATCH'; end if;
 insert into test_sale values(p_id,plan,p_paid,v_total) on conflict do nothing;
 get diagnostics n=row_count;
 if n=0 then
   select * into existing from test_sale where id=p_id;
   if existing.quote is distinct from plan or existing.paid_satang is distinct from p_paid then raise exception 'TEST_RETRY_CONFLICT'; end if;
   return existing.quote;
 end if;
 for row in select (x->>'ingredient_id')::uuid id,(x->>'required_quantity')::numeric qty from jsonb_array_elements(plan->'stock_requirements') x order by 1 loop
   update test_stock set on_hand=on_hand-row.qty where id=row.id and on_hand>=row.qty;
   if not found then raise exception 'TEST_INSUFFICIENT_STOCK'; end if;
   insert into test_ledger values(p_id,row.id,row.qty);
 end loop;
 return plan;
end $$;
do $$
declare sid uuid:='00000000-0000-0000-0000-000000000099'; other uuid:='00000000-0000-0000-0000-000000000098'; q jsonb;
begin
 q:=pg_temp.test_checkout(sid,9400,18800);
 if (select on_hand from test_stock where id='00000000-0000-0000-0000-000000000007')<>96
 or (select on_hand from test_stock where id='00000000-0000-0000-0000-000000000012')<>94
 or (select on_hand from test_stock where id='00000000-0000-0000-0000-000000000013')<>100
 or (select on_hand from test_stock where id='00000000-0000-0000-0000-000000000010')<>92
 or (select receipt_satang from test_sale where id=sid)<>18800
 or (select paid_satang from test_sale where id=sid)<>18800 then raise exception 'Synthetic stock/settlement mismatch'; end if;
 if pg_temp.test_checkout(sid,9400,18800) is distinct from q or (select count(*) from test_ledger)<>3 then raise exception 'Duplicate synthetic deduction'; end if;
 begin
   perform pg_temp.test_checkout(other,9400,18799); raise exception 'Wrong payment accepted';
 exception when others then if sqlerrm<>'TEST_PAYMENT_MISMATCH' then raise; end if; end;
 update test_stock set on_hand=0 where id='00000000-0000-0000-0000-000000000012';
 begin
   perform pg_temp.test_checkout(other,9400,18800); raise exception 'Insufficient stock accepted';
 exception when others then if sqlerrm<>'TEST_INSUFFICIENT_STOCK' then raise; end if; end;
 if (select count(*) from test_sale)<>1 or (select count(*) from test_ledger)<>3
 or (select on_hand from test_stock where id='00000000-0000-0000-0000-000000000007')<>96
 or (select on_hand from test_stock where id='00000000-0000-0000-0000-000000000010')<>92 then raise exception 'Insufficient stock failed atomic rollback'; end if;
end $$;
rollback;
do $$ begin
 if exists(select 1 from public.ingredients where quantity_on_hand<>100 or avg_unit_cost<>12.3 or last_purchase_unit_cost<>23.4) then raise exception 'Quote modified source stock/cost'; end if;
end $$;
select 'POS118 cashier catalog/quote and synthetic settlement invariant PASS' as result;
