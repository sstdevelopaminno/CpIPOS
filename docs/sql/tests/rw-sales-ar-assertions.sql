\set ON_ERROR_STOP on
do $guard$ begin if current_database()<>'rw_warehouse_test' then raise exception 'DISPOSABLE_DATABASE_REQUIRED'; end if; end $guard$;
begin;
-- Independent fixture; rollback before existing concurrent receipt assertion.
update public.ingredients set quantity_on_hand=20,avg_unit_cost=2.25 where id='00000000-0000-0000-0000-000000000051';
insert into public.rw_sale_price_rules(tenant_id,branch_id,product_id,retail_minor,wholesale_minor,wholesale_min_pieces,carton_pieces,pack_pieces) values('00000000-0000-0000-0000-000000000001','00000000-0000-0000-0000-000000000011','00000000-0000-0000-0000-000000000041',500,400,6,6,3);
insert into public.rw_credit_customers(tenant_id,id,code,name,credit_limit_minor) values('00000000-0000-0000-0000-000000000001','00000000-0000-0000-0000-000000000701','TEST-CREDIT','Synthetic credit customer',3000);
set local role service_role;
do $test$
declare t uuid:='00000000-0000-0000-0000-000000000001';b uuid:='00000000-0000-0000-0000-000000000011';
 owner_id uuid:='00000000-0000-0000-0000-000000000031';acct uuid:='00000000-0000-0000-0000-000000000032';
 customer_id_value uuid:='00000000-0000-0000-0000-000000000701';
 s1 uuid:='00000000-0000-0000-0000-000000000702';s2 uuid:='00000000-0000-0000-0000-000000000703';s3 uuid:='00000000-0000-0000-0000-000000000704';
 r1 uuid:='00000000-0000-0000-0000-000000000705';r2 uuid:='00000000-0000-0000-0000-000000000706';
 a jsonb; carton jsonb:='[{"product_id":"00000000-0000-0000-0000-000000000041","quantity":1,"unit":"carton"}]';
 piece jsonb:='[{"product_id":"00000000-0000-0000-0000-000000000041","quantity":2,"unit":"piece"}]';
 due date:=(now() at time zone 'Asia/Bangkok')::date+30;
begin
 if has_function_privilege('authenticated','public.rw_sale_test_candidate(uuid,uuid,uuid,uuid,uuid,text,date,jsonb,text)','EXECUTE') then raise exception 'RW_BROWSER_GRANTED'; end if;
 a:=public.rw_sale_test_candidate(t,b,owner_id,s1,customer_id_value,'credit',due,carton,null);
 if (a->>'total_minor')::bigint<>2400 or (a->>'cogs_minor')::bigint<>1350 then raise exception 'RW_CARTON_PRICE_COGS'; end if;
 if public.rw_sale_test_candidate(t,b,owner_id,s1,customer_id_value,'credit',due,carton,null) is distinct from a then raise exception 'RW_SALE_RETRY'; end if;
 begin perform public.rw_sale_test_candidate(t,b,owner_id,s2,customer_id_value,'credit',due,piece,null);raise exception 'EXPECTED_FAILURE';
 exception when others then if sqlerrm<>'CREDIT_LIMIT_EXCEEDED' then raise; end if; end;
 if (select quantity_on_hand from public.ingredients where id='00000000-0000-0000-0000-000000000051')<>14 then raise exception 'RW_FAILED_SALE_MOVED_STOCK';end if;
 begin perform public.rw_ar_test_receive_candidate(t,b,acct,r1,s1,2401,'cash','SYNTHETIC: overpay');raise exception 'EXPECTED_FAILURE';
 exception when others then if sqlerrm<>'AR_OVERPAYMENT' then raise;end if;end;
 a:=public.rw_ar_test_receive_candidate(t,b,acct,r1,s1,1000,'bank_transfer','SYNTHETIC: receipt 1');
 if public.rw_ar_test_receive_candidate(t,b,acct,r1,s1,1000,'bank_transfer','SYNTHETIC: receipt 1') is distinct from a then raise exception 'RW_AR_RETRY';end if;
 a:=public.rw_sale_test_candidate(t,b,owner_id,s2,customer_id_value,'credit',due,piece,null);
 if (a->>'total_minor')::bigint<>1000 or (a->>'cogs_minor')::bigint<>450 then raise exception 'RW_RETAIL_PRICE_COGS';end if;
 begin perform public.rw_sale_test_candidate(t,b,owner_id,s3,null,'cash',null,'[{"product_id":"00000000-0000-0000-0000-000000000041","quantity":100,"unit":"piece"}]','SYNTHETIC: cash');raise exception 'EXPECTED_FAILURE';
 exception when others then if sqlerrm<>'INSUFFICIENT_STOCK' then raise;end if;end;
 a:=public.rw_sale_test_candidate(t,b,owner_id,s3,null,'cash',null,piece,'SYNTHETIC: cash');
 if (a->>'total_minor')::bigint<>1000 then raise exception 'RW_CASH_TOTAL';end if;
 perform public.rw_ar_test_receive_candidate(t,b,acct,r2,s1,1400,'cash','SYNTHETIC: receipt 2');
 if (select quantity_on_hand from public.ingredients where id='00000000-0000-0000-0000-000000000051')<>10 then raise exception 'RW_FINAL_STOCK';end if;
 if (select count(*) from public.rw_sale_test_orders where tenant_id=t)<>3 or (select count(*) from public.rw_ar_test_receipts where tenant_id=t)<>2 then raise exception 'RW_DUPLICATE_EVENTS';end if;
 if (select sum(total_minor) from public.rw_sale_test_orders where tenant_id=t and payment='credit')-(select sum(amount_minor) from public.rw_ar_test_receipts where tenant_id=t)<>1000 then raise exception 'RW_AR_OUTSTANDING';end if;
 a:=public.rw_sale_test_candidate(t,b,owner_id,'00000000-0000-0000-0000-000000000707',null,'cash',null,'[{"product_id":"00000000-0000-0000-0000-000000000041","quantity":1,"unit":"pack"}]','SYNTHETIC: pack');
 if (a->>'total_minor')::bigint<>1500 or (a->>'cogs_minor')::bigint<>675 then raise exception 'RW_PACK_PRICE_COGS';end if;
 if (select quantity_on_hand from public.ingredients where id='00000000-0000-0000-0000-000000000051')<>7 then raise exception 'RW_PACK_STOCK';end if;
end $test$;
rollback;
select 'RW RETAIL WHOLESALE SALES AND AR PASSED';
