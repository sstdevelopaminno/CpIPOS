-- Only test fixture creates an original journal; NEVER reconstruct missing live GL.
do $seed$
declare t uuid:='00000000-0000-0000-0000-000000000001';b uuid:='00000000-0000-0000-0000-000000000011';a uuid:='00000000-0000-0000-0000-000000000031';p uuid:='00000000-0000-0000-0000-000000000032';s uuid:='00000000-0000-0000-0000-000000000992';req uuid:='00000000-0000-0000-0000-0000000009e2';rev uuid:='00000000-0000-0000-0000-0000000009e3';j uuid:='00000000-0000-0000-0000-0000000009e4';d uuid;oid uuid;h text;day date:=(clock_timestamp() at time zone 'Asia/Bangkok')::date;q public.rw_checkout_quotes%rowtype;
cash uuid:='00000000-0000-0000-0000-0000000009f1';revenue uuid:='00000000-0000-0000-0000-0000000009f2';cogs uuid:='00000000-0000-0000-0000-0000000009f3';inventory uuid:='00000000-0000-0000-0000-0000000009f4';
begin
 select * into strict q from public.rw_checkout_quotes where tenant_id=t and branch_id=b and request_id=req;oid:=q.order_id;
 h:=public.rw_cash_compensation_plan_v1(t,b,a,s,req)->>'planHash';
 begin perform public.rw_cash_original_gl_fixture_v1(t,b,a,s,req,j);raise exception 'EXPECTED_FAILURE';exception when others then if sqlerrm<>'RW_ORIGINAL_GL_REQUIRED' then raise;end if;end;
 perform public.rw_cash_ack_paid_v1(t,b,a,s,req,oid,3150,3500,350);
 insert into public.finance_accounting_chart(id,tenant_id,account_code,account_name,account_type,created_by) values(cash,t,'FIX-RW-CASH','Fixture cash','asset',p),(revenue,t,'FIX-RW-REV','Fixture revenue','income',p),(cogs,t,'FIX-RW-COGS','Fixture COGS','expense',p),(inventory,t,'FIX-RW-INV','Fixture inventory','asset',p);
 insert into public.rw_cash_gl_mapping_fixture_v1 values(t,b,cash,revenue,cogs,inventory);
 insert into public.finance_accounting_periods(tenant_id,branch_id,period_month) values(t,b,date_trunc('month',day)::date) on conflict do nothing;
 if public.rw_cash_post_sale_gl_fixture_v1(t,b,a,s,req,j,p) is distinct from j then raise exception 'RW_GL_POST';end if;
 if public.rw_cash_post_sale_gl_fixture_v1(t,b,a,s,req,j,p) is distinct from j then raise exception 'RW_GL_POST_REPLAY';end if;
 if (select count(*) from public.finance_accounting_journals where tenant_id=t and branch_id=b and posting_key='synthetic-rw-sale/'||req::text)<>1 then raise exception 'RW_GL_POST_DUPLICATE';end if;
 if public.rw_cash_original_gl_fixture_v1(t,b,a,s,req,j)->>'originalJournalId' is distinct from j::text then raise exception 'RW_GL_ATTRIBUTION';end if;
 update public.finance_accounting_periods set locked_at=now() where tenant_id=t and branch_id=b and period_month=date_trunc('month',day)::date;
 begin perform public.rw_cash_compensate_fixture_v1(t,b,a,s,req,j,rev,h,'SYNTHETIC-FULL-RETURN');raise exception 'EXPECTED_FAILURE';exception when others then if sqlerrm<>'RW_COMPENSATION_PERIOD_CLOSED' then raise;end if;end;
 update public.finance_accounting_periods set locked_at=null where tenant_id=t and branch_id=b and period_month=date_trunc('month',day)::date;
 begin perform public.rw_cash_compensate_fixture_v1(t,b,a,s,req,j,rev,repeat('0',64),'SYNTHETIC-FULL-RETURN');raise exception 'EXPECTED_FAILURE';exception when others then if sqlerrm<>'RW_COMPENSATION_PLAN_CHANGED' then raise;end if;end;
 -- Force a rollback AFTER both stock and journal changes; all must disappear.
 begin perform public.rw_cash_compensate_fixture_v1(t,b,a,s,req,j,rev,h,'SYNTHETIC-FULL-RETURN');raise exception 'SYNTHETIC_ROLLBACK';exception when others then if sqlerrm<>'SYNTHETIC_ROLLBACK' then raise;end if;end;
 if exists(select 1 from public.rw_cash_compensation_fixture_v1) or exists(select 1 from public.finance_accounting_documents where tenant_id=t and branch_id=b and request_key=rev) or (select quantity_on_hand from public.ingredients where id='00000000-0000-0000-0000-000000000051')<>0 or exists(select 1 from public.stock_movements where ref_id=oid and movement_type='sale_void_restore') then raise exception 'RW_COMPENSATION_ROLLBACK';end if;
 if has_function_privilege('service_role','public.rw_cash_compensate_fixture_v1(uuid,uuid,uuid,uuid,uuid,uuid,uuid,text,text)','execute') then raise exception 'RW_COMPENSATION_ACL';end if;
end $seed$;
