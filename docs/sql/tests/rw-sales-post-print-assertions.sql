\ir ../rw-sales-post-print-candidate.sql
-- Execute after both completed writer vectors. Explicit fixture approvals only.
insert into public.rw_sales_post_test_approvals
select tenant_id,branch_id,request_id,'00000000-0000-0000-0000-000000000032',public.rw_sales_journal_proposal_candidate(tenant_id,branch_id,'00000000-0000-0000-0000-000000000032',request_id)
from public.rw_checkout_quotes where request_id='00000000-0000-0000-0000-0000000009a3';
insert into public.rw_print_test_routes values
('00000000-0000-0000-0000-000000000001','00000000-0000-0000-0000-000000000011','00000000-0000-0000-0000-000000000b01','00000000-0000-0000-0000-000000000b02',80,2,true);
set local role service_role;
do $test$ declare t uuid:='00000000-0000-0000-0000-000000000001';b uuid:='00000000-0000-0000-0000-000000000011';a uuid:='00000000-0000-0000-0000-000000000031';acc uuid:='00000000-0000-0000-0000-000000000032';req uuid:='00000000-0000-0000-0000-0000000009a3';other_req uuid:='00000000-0000-0000-0000-0000000009c1';route uuid:='00000000-0000-0000-0000-000000000b01';copy_id uuid:='00000000-0000-0000-0000-000000000b03';
 j jsonb;p jsonb;c jsonb;sid uuid;jn uuid;oid uuid;initial_gl bigint;
begin
 select count(*) into initial_gl from public.finance_accounting_journals;
 if has_function_privilege('authenticated','rw_sale_post_test_private.post_sale(uuid,uuid,uuid,uuid)','execute') or has_table_privilege('service_role','public.rw_sales_post_test_approvals','insert') or has_table_privilege('service_role','public.rw_print_test_requests','update') then raise exception 'RW_POST_ACL';end if;
 begin perform rw_sale_post_test_private.post_sale(t,b,acc,other_req);raise exception 'EXPECTED_FAILURE';exception when others then if sqlerrm<>'RW_SALES_POST_APPROVAL_REQUIRED' then raise;end if;end;
 begin perform rw_sale_post_test_private.post_sale(t,b,a,req);raise exception 'EXPECTED_FAILURE';exception when others then if sqlerrm<>'finance_accounting_actor_forbidden' then raise;end if;end;
 j:=rw_sale_post_test_private.post_sale(t,b,acc,req);jn:=(j->>'journalId')::uuid;
 if j->>'duplicate'<>'false' or rw_sale_post_test_private.post_sale(t,b,acc,req)->>'journalId' is distinct from j->>'journalId' or rw_sale_post_test_private.post_sale(t,b,acc,req)->>'duplicate'<>'true' then raise exception 'RW_POST_REPLAY';end if;
 if (select count(*) from public.finance_accounting_journals)<>initial_gl+1 or (select count(*) from public.finance_accounting_journal_lines where journal_id=jn)<>6 or (select sum(debit_minor) from public.finance_accounting_journal_lines where journal_id=jn)<>3360 or (select sum(credit_minor) from public.finance_accounting_journal_lines where journal_id=jn)<>3360
 or not exists(select 1 from public.finance_accounting_documents where posted_journal_id=jn and amount_minor=2160 and tax_minor=141 and document_kind='rw_pos_sale_test') then raise exception 'RW_POST_PERSISTENCE';end if;
 begin perform rw_sale_post_test_private.hold_receipt(t,b,a,req,route,copy_id);raise exception 'EXPECTED_FAILURE';exception when others then if sqlerrm<>'RW_PRINT_ORIGINAL_REQUIRED' then raise;end if;end;
 p:=rw_sale_post_test_private.hold_receipt(t,b,a,req,route);
 if not(p @> '{"duplicate":false,"status":"held","physicalPrint":false}') or jsonb_array_length(p->'jobIds')<>2 then raise exception 'RW_PRINT_HELD';end if;
 if rw_sale_post_test_private.hold_receipt(t,b,a,req,route)->'jobIds' is distinct from p->'jobIds' or rw_sale_post_test_private.hold_receipt(t,b,a,req,route)->>'duplicate'<>'true' then raise exception 'RW_PRINT_HELD_REPLAY';end if;
 c:=rw_sale_post_test_private.hold_receipt(t,b,a,req,route,copy_id);
 if c->'jobIds'=p->'jobIds' or rw_sale_post_test_private.hold_receipt(t,b,a,req,route,copy_id)->'jobIds' is distinct from c->'jobIds' or (select count(*) from public.rw_print_test_requests where request_id=req)<>4 then raise exception 'RW_PRINT_COPY_REPLAY';end if;
 select shift_id,order_id into strict sid,oid from public.rw_checkout_quotes where tenant_id=t and branch_id=b and request_id=req;
 if not(public.rw_shift_reconciliation_candidate(t,b,acc,sid) @> '{"saleCount":2,"paidMinor":4995,"cashMinor":3995,"transferMinor":1000,"vatMinor":326,"cogsMinor":2400,"postedLinkCount":1,"unpostedCount":1,"cashDrawerReconciled":false}') then raise exception 'RW_SHIFT_RECONCILIATION';end if;
 if (select count(*) from public.payments where order_id=oid)<>2 or (select quantity_on_hand from public.ingredients where id='00000000-0000-0000-0000-000000000051')<>6 then raise exception 'RW_POST_PRINT_SIDE_EFFECT';end if;
end $test$;
reset role;
do $negative$ declare t uuid:='00000000-0000-0000-0000-000000000001';b uuid:='00000000-0000-0000-0000-000000000011';a uuid:='00000000-0000-0000-0000-000000000031';acc uuid:='00000000-0000-0000-0000-000000000032';req uuid:='00000000-0000-0000-0000-0000000009a3';route uuid:='00000000-0000-0000-0000-000000000b01';jn uuid;
begin
 select journal_id into strict jn from public.rw_sales_post_test_links where request_id=req;
 begin update public.finance_accounting_journal_lines set debit_minor=debit_minor+1 where journal_id=jn and line_no=1;
 raise exception 'EXPECTED_FAILURE';exception when others then if sqlerrm<>'finance_accounting_append_only' then raise;end if;end;
 -- Existing journal is append-only; test replay conflict using the separate fixture link.
 begin update public.rw_sales_post_test_links set proposal=proposal||'{"tampered":true}'::jsonb where request_id=req;
 perform rw_sale_post_test_private.post_sale(t,b,acc,req);raise exception 'EXPECTED_FAILURE';exception when others then if sqlerrm<>'RW_SALES_POST_REPLAY_CONFLICT' then raise;end if;end;
 begin update public.rw_print_test_routes set paper_width=58 where route_id=route;
 perform rw_sale_post_test_private.hold_receipt(t,b,a,req,route);raise exception 'EXPECTED_FAILURE';exception when others then if sqlerrm<>'RW_PRINT_HELD_REPLAY_CONFLICT' then raise;end if;end;
 begin update public.rw_print_test_routes set enabled=false where route_id=route;
 perform rw_sale_post_test_private.hold_receipt(t,b,a,req,route);raise exception 'EXPECTED_FAILURE';exception when others then if sqlerrm<>'RW_PRINT_HELD_ROUTE_DENIED' then raise;end if;end;
end $negative$;
select 'RW SALES GL POST / HELD PRINT / SHIFT RECONCILIATION PASSED';
