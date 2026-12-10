-- Disposable-only; included in the existing transaction which rolls back.
\ir ../rw-opening-gl-posting-candidate.sql
do $writer$
declare
 t uuid:='00000000-0000-0000-0000-000000000001'; b uuid:='00000000-0000-0000-0000-000000000011';
 owner_id uuid:='00000000-0000-0000-0000-000000000031'; accountant uuid:='00000000-0000-0000-0000-000000000032';
 p uuid:='00000000-0000-0000-0000-000000000045'; p2 uuid:='00000000-0000-0000-0000-000000000046';
 i uuid:='00000000-0000-0000-0000-000000000055'; req uuid:=gen_random_uuid(); req2 uuid:=gen_random_uuid();
 inv uuid; off uuid; v timestamptz; res jsonb; retry jsonb; journal uuid; before_movements bigint;
 day date:='2026-12-01';
begin
 if has_function_privilege('anon','public.rw_opening_gl_post_candidate(uuid,uuid,uuid,uuid)','execute')
 or has_function_privilege('authenticated','public.rw_opening_gl_post_candidate(uuid,uuid,uuid,uuid)','execute')
 or has_function_privilege('service_role','app.rw_opening_gl_match_internal_candidate(uuid,uuid,uuid,uuid,uuid,uuid,bigint,date,text)','execute')
 or has_table_privilege('service_role','public.rw_opening_gl_approved_baseline_candidate','INSERT') then raise exception 'RW_OPENING_GL_WRITER_ACL';end if;
 select id into inv from public.finance_accounting_chart where tenant_id=t and account_code='FIXTURE-OPEN-INV';
 select id into off from public.finance_accounting_chart where tenant_id=t and account_code='FIXTURE-OPEN-OFF';
 set local role service_role;
 select updated_at into v from public.products where id=p;
 perform public.rw_quantity_only_resolve_cost_v1(t,b,p,owner_id,req,v,2.50,'fixture writer verified cost');
 select updated_at into v from public.products where id=p2;
 perform public.rw_quantity_only_resolve_cost_v1(t,b,p2,owner_id,req2,v,2.50,'fixture writer verified cost');
 set constraints public.trg_rw_resolution_commit immediate;
 set constraints public.trg_rw_resolution_commit deferred;
 begin perform public.rw_opening_gl_post_candidate(t,b,accountant,req);raise exception 'EXPECTED_FAILURE';exception when others then if sqlerrm<>'RW_OPENING_GL_BASELINE_REQUIRED' then raise;end if;end;
 reset role;
 insert into public.rw_opening_gl_approved_baseline_candidate(resolution_request_id,tenant_id,branch_id,product_id,inventory_account_id,offset_account_id,prior_minor,cutover,evidence,approved_by)
 values(req,t,b,p,inv,off,250,day,'fixture positive difference',accountant),(req2,t,b,p2,inv,off,1500,day,'fixture negative difference',accountant);
 insert into public.finance_accounting_periods(tenant_id,branch_id,period_month,locked_at,locked_by) values(t,b,day,clock_timestamp(),accountant);
 select count(*) into before_movements from public.stock_movements;
 set local role service_role;
 begin perform public.rw_opening_gl_post_candidate(t,b,accountant,req);raise exception 'EXPECTED_FAILURE';exception when others then if sqlerrm<>'RW_OPENING_GL_PERIOD_REQUIRED' then raise;end if;end;
 begin perform public.rw_opening_gl_post_candidate(t,b,owner_id,req);raise exception 'EXPECTED_FAILURE';exception when insufficient_privilege then null;end;
 if exists(select 1 from public.finance_accounting_documents where request_key in(req,req2)) then raise exception 'RW_OPENING_GL_DENIAL_EFFECT';end if;
 reset role;
 update public.finance_accounting_periods set locked_at=null,locked_by=null where tenant_id=t and branch_id=b and period_month=day;
 set local role service_role;
 res:=public.rw_opening_gl_post_candidate(t,b,accountant,req);
 journal:=(res->>'journal_id')::uuid;
 if res->'duplicate_request' is distinct from 'false'::jsonb or res->>'delta_minor' is distinct from '500' then raise exception 'RW_OPENING_GL_POST_POSITIVE';end if;
 retry:=public.rw_opening_gl_post_candidate(t,b,accountant,req);
 if retry->'duplicate_request' is distinct from 'true'::jsonb or retry->>'journal_id' is distinct from journal::text then raise exception 'RW_OPENING_GL_POST_REPLAY';end if;
 res:=public.rw_opening_gl_post_candidate(t,b,accountant,req2);
 if res->>'delta_minor' is distinct from '-250' or not exists(select 1 from public.finance_accounting_journal_lines where journal_id=(res->>'journal_id')::uuid and account_id=off and debit_minor=250) then raise exception 'RW_OPENING_GL_POST_NEGATIVE';end if;
 if (select count(*) from public.finance_accounting_documents where request_key in(req,req2))<>2
 or (select count(*) from public.stock_movements)<>before_movements
 or not exists(select 1 from public.ingredients where id=i and quantity_on_hand=3 and avg_unit_cost=2.50) then raise exception 'RW_OPENING_GL_STOCK_OR_DUPLICATE_EFFECT';end if;
 reset role;
 -- Zero difference must not be called a successful posting merely because
 -- a journal already exists for that resolution.
 reset role;
 insert into public.rw_opening_gl_approved_baseline_candidate(resolution_request_id,tenant_id,branch_id,product_id,inventory_account_id,offset_account_id,prior_minor,cutover,evidence,approved_by)
 select request_id,t,b,product_id,inv,off,2000,day,'fixture unverified zero difference',accountant from public.rw_quantity_only_resolutions_v1 where product_id='00000000-0000-0000-0000-000000000043';
 set local role service_role;
 begin
  perform public.rw_opening_gl_post_candidate(t,b,accountant,(select request_id from public.rw_quantity_only_resolutions_v1 where product_id='00000000-0000-0000-0000-000000000043'));
  raise exception 'EXPECTED_FAILURE';
 exception when others then if sqlerrm<>'RW_OPENING_GL_NOT_POSTABLE' then raise;end if;end;
 if (select count(*) from public.finance_accounting_journals where tenant_id=t and branch_id=b)<>3 then raise exception 'RW_OPENING_ZERO_DELTA_EFFECT';end if;
 reset role;
end $writer$;
select 'RW OPENING GL ZERO DIFFERENCE WITHOUT VERIFIED PRIOR BASELINE DENIED (DISPOSABLE)';
select 'RW OPENING GL POSTING / APPROVED BASELINE / LOCKED PERIOD / SIGNED DELTA / REPLAY / NO STOCK EFFECT PASSED (DISPOSABLE)';
