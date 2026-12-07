\set ON_ERROR_STOP on
begin;
\ir ../rw-advanced-warehouse-candidate.sql
insert into public.users_profiles(id) values('00000000-0000-0000-0000-000000000034');
insert into public.user_branch_roles values('00000000-0000-0000-0000-000000000001','00000000-0000-0000-0000-000000000011','00000000-0000-0000-0000-000000000034','owner');
insert into public.rw_warehouses(tenant_id,id,code,name) values('00000000-0000-0000-0000-000000000001','00000000-0000-0000-0000-000000000701','COUNT-TEST','Synthetic count warehouse');
insert into public.rw_warehouse_balances(tenant_id,warehouse_id,sku) values('00000000-0000-0000-0000-000000000001','00000000-0000-0000-0000-000000000701','COUNT-X');
set local role service_role;
do $test$
declare t uuid:='00000000-0000-0000-0000-000000000001';b uuid:='00000000-0000-0000-0000-000000000011';a uuid:='00000000-0000-0000-0000-000000000031';reviewer uuid:='00000000-0000-0000-0000-000000000034';w uuid:='00000000-0000-0000-0000-000000000701';q uuid:='00000000-0000-0000-0000-000000000702';stale uuid:='00000000-0000-0000-0000-000000000703';zero_id uuid:='00000000-0000-0000-0000-000000000704';positive uuid:='00000000-0000-0000-0000-000000000705';x jsonb;
begin
 if has_function_privilege('authenticated','public.rw_warehouse_count_decide_candidate(uuid,uuid,uuid,uuid,text)','execute') or has_table_privilege('anon','public.rw_warehouse_count_candidate','select') then raise exception 'RW_COUNT_ACL';end if;
 perform public.rw_inbound_candidate(t,w,a,gen_random_uuid(),'COUNT-X',10,10001,'Synthetic count opening');
 begin perform public.rw_warehouse_count_prepare_candidate(t,b,a,q,w,'COUNT-X',8,'Synthetic physical count',9,10001,1);raise exception 'EXPECTED_FAILURE';exception when others then if sqlerrm<>'RW_COUNT_STALE' then raise;end if;end;
 x:=public.rw_warehouse_count_prepare_candidate(t,b,a,q,w,'COUNT-X',8,'Synthetic physical count',10,10001,1);
 if not(x @> '{"expected_quantity":10,"expected_minor":10001,"duplicate":false}') then raise exception 'RW_COUNT_SNAPSHOT';end if;
 if not(public.rw_warehouse_count_prepare_candidate(t,b,a,q,w,'COUNT-X',8,'Synthetic physical count',10,10001,1) @> '{"duplicate":true}') then raise exception 'RW_COUNT_PREPARE_REPLAY';end if;
 begin perform public.rw_warehouse_count_decide_candidate(t,b,a,q,'approve');raise exception 'EXPECTED_FAILURE';exception when others then if sqlerrm<>'SEPARATE_APPROVER_REQUIRED' then raise;end if;end;
 begin perform public.rw_warehouse_count_decide_candidate(t,'00000000-0000-0000-0000-000000000012',reviewer,q,'approve');raise exception 'EXPECTED_FAILURE';exception when others then if sqlerrm<>'FORBIDDEN_PROCUREMENT' then raise;end if;end;
 x:=public.rw_warehouse_count_decide_candidate(t,b,reviewer,q,'approve');
 if not(x @> '{"quantity_delta":-2,"value_delta_minor":-2000,"duplicate":false}') then raise exception 'RW_COUNT_COST';end if;
 if not(public.rw_warehouse_count_decide_candidate(t,b,reviewer,q,'approve') @> '{"duplicate":true}') or (select count(*) from public.rw_warehouse_ledger where tenant_id=t and request_id=q)<>1 then raise exception 'RW_COUNT_REPLAY';end if;
 perform public.rw_warehouse_count_prepare_candidate(t,b,a,stale,w,'COUNT-X',7,'Synthetic stale count',8,8001,2);
 perform public.rw_inbound_candidate(t,w,a,gen_random_uuid(),'COUNT-X',2,2000,'Synthetic receipt after count');
 begin perform public.rw_warehouse_count_decide_candidate(t,b,reviewer,stale,'approve');raise exception 'EXPECTED_FAILURE';exception when others then if sqlerrm<>'RW_COUNT_STALE' then raise;end if;end;
 perform public.rw_warehouse_count_decide_candidate(t,b,reviewer,stale,'reject');
 x:=public.rw_warehouse_dashboard_candidate(t,b,a,w,0);
 if not(x @> '{"balances":[{"sku":"COUNT-X","quantity":"10","carrying_minor":"10001"}],"checkoutEnabled":false,"glPosted":false}') then raise exception 'RW_COUNT_DASHBOARD';end if;
 perform public.rw_warehouse_count_prepare_candidate(t,b,a,zero_id,w,'COUNT-X',0,'Synthetic count zero',10,10001,3);
 perform public.rw_warehouse_count_decide_candidate(t,b,reviewer,zero_id,'approve');
 if not(public.rw_warehouse_dashboard_candidate(t,b,a,w,0) @> '{"balances":[{"sku":"COUNT-X","quantity":"0","carrying_minor":"0"}]}') then raise exception 'RW_COUNT_ZERO_RESIDUAL';end if;
 perform public.rw_warehouse_count_prepare_candidate(t,b,a,positive,w,'COUNT-X',1,'Synthetic unknown cost',0,0,4);
 begin perform public.rw_warehouse_count_decide_candidate(t,b,reviewer,positive,'approve');raise exception 'EXPECTED_FAILURE';exception when others then if sqlerrm<>'RW_COUNT_COST_BASIS_REQUIRED' then raise;end if;end;
 if exists(select 1 from public.rw_warehouse_finance_intents_candidate where tenant_id=t and event='count_adjustment') then raise exception 'RW_COUNT_UNREVIEWED_GL';end if;
end $test$;
rollback;
select 'RW WAREHOUSE COUNT / SEPARATE APPROVAL / STALE FENCE / WEIGHTED COST / MOVEMENT REPLAY / ZERO RESIDUAL PASSED (DISPOSABLE)';
