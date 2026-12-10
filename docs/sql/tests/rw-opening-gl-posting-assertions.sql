-- Disposable-only; included in the existing transaction which rolls back.
\ir ../rw-opening-gl-posting-candidate.sql
do $writer$
declare
 t uuid:='00000000-0000-0000-0000-000000000001'; b uuid:='00000000-0000-0000-0000-000000000011';
 owner_id uuid:='00000000-0000-0000-0000-000000000031'; accountant uuid:='00000000-0000-0000-0000-000000000032';
 p uuid:='00000000-0000-0000-0000-000000000045'; p2 uuid:='00000000-0000-0000-0000-000000000046';
 i uuid:='00000000-0000-0000-0000-000000000055'; req uuid:=gen_random_uuid(); req2 uuid:=gen_random_uuid();
 inv uuid; off uuid; v timestamptz; res jsonb; retry jsonb; journal uuid; before_movements bigint;
 p0 uuid:='00000000-0000-0000-0000-000000000047'; i0 uuid:='00000000-0000-0000-0000-000000000057';
 o0 uuid:=gen_random_uuid(); z0 uuid:=gen_random_uuid(); d0 uuid:=gen_random_uuid(); j0 uuid:=gen_random_uuid(); snapshot jsonb;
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
 -- Dedicated existing journal fixture for a new, separately counted product.
 insert into public.products(id,tenant_id,branch_id,sku,stock_deduction_mode,metadata) values
 (p0,t,b,'ZERO-DELTA','recipe_deduction','{"catalog_count_source":{"unit":"unit","counted_quantity":4,"sources":[{"batch":90,"line":1,"qty":4}]}}');
 insert into public.ingredients(id,tenant_id,branch_id,name,base_unit,quantity_on_hand,avg_unit_cost) values(i0,t,b,'STOCK:ZERO-DELTA','piece',0,0);
 insert into public.recipes(tenant_id,branch_id,product_id,ingredient_id,quantity_per_item) values(t,b,p0,i0,1);
 set local role service_role;
 select updated_at into v from public.products where id=p0;
 perform public.rw_quantity_only_opening_v1(t,b,p0,owner_id,o0,owner_id,4,v,'fixture zero count');
 select updated_at into v from public.products where id=p0;
 perform public.rw_quantity_only_resolve_cost_v1(t,b,p0,owner_id,z0,v,2.50,'fixture zero verified cost');
 set constraints public.trg_rw_resolution_commit immediate;
 set constraints public.trg_rw_resolution_commit deferred;
 reset role;
 insert into public.rw_opening_gl_approved_baseline_candidate(resolution_request_id,tenant_id,branch_id,product_id,inventory_account_id,offset_account_id,prior_minor,cutover,evidence,approved_by)
 values(z0,t,b,p0,inv,off,1000,day,'fixture dedicated prior balance',accountant);
 snapshot:=jsonb_build_object('source','rw_opening_prior','product_id',p0,'opening_request_id',o0,'resolution_request_id',z0,'opening_minor','1000','inventory_account_id',inv,'offset_account_id',off,'cutover',day,'evidence','fixture dedicated prior balance');
 insert into public.finance_accounting_documents(id,tenant_id,branch_id,document_kind,document_no,counterparty_name,document_date,currency,amount_minor,tax_minor,status,request_key,request_snapshot,prepared_by,approved_by,approved_at,issued_at)
 values(d0,t,b,'inventory_opening','FIXTURE-PRIOR-ZERO','Synthetic already booked',day,'THB',1000,0,'issued',gen_random_uuid(),snapshot,owner_id,accountant,now(),now());
 insert into public.finance_accounting_journals(id,tenant_id,branch_id,document_id,posting_key,event_type,currency,accounting_date,debit_total_minor,credit_total_minor,posted_by)
 values(j0,t,b,d0,'rw-opening-prior/'||z0::text,'document_issued','THB',day,1000,1000,accountant);
 update public.finance_accounting_documents set posted_journal_id=j0 where id=d0;
 insert into public.finance_accounting_journal_lines(tenant_id,branch_id,journal_id,line_no,account_id,currency,debit_minor,credit_minor)
 values(t,b,j0,1,inv,'THB',1000,0),(t,b,j0,2,inv,'THB',0,1000);
 insert into public.rw_opening_gl_zero_source_candidate values(z0,t,b,j0);
 set local role service_role;
 begin perform public.rw_opening_gl_post_candidate(t,b,accountant,z0);raise exception 'EXPECTED_FAILURE';exception when others then if sqlerrm<>'RW_OPENING_GL_ZERO_SOURCE_MISMATCH' then raise;end if;end;
 reset role;
 if exists(select 1 from public.rw_opening_gl_zero_verified_candidate) then raise exception 'RW_OPENING_ZERO_FAILED_EFFECT';end if;
 alter table public.finance_accounting_journal_lines disable trigger finance_accounting_journal_lines_no_mutation;
 update public.finance_accounting_journal_lines set account_id=off where journal_id=j0 and line_no=2;
 alter table public.finance_accounting_journal_lines enable trigger finance_accounting_journal_lines_no_mutation;
 -- A dedicated journal may not be assigned to a second resolution.
 begin insert into public.rw_opening_gl_zero_source_candidate
 values((select request_id from public.rw_quantity_only_resolutions_v1 where product_id='00000000-0000-0000-0000-000000000043'),t,b,j0);
 raise exception 'EXPECTED_FAILURE';exception when unique_violation then null;end;
 select count(*) into before_movements from public.stock_movements;
 set local role service_role;
 if has_table_privilege('service_role','public.rw_opening_gl_zero_source_candidate','INSERT')
 or has_table_privilege('service_role','public.rw_opening_gl_zero_verified_candidate','INSERT') then raise exception 'RW_OPENING_ZERO_ACL';end if;
 res:=public.rw_opening_gl_post_candidate(t,b,accountant,z0);
 if res->>'status' is distinct from 'existing_gl_verified' or res->>'existing_journal_id' is distinct from j0::text or res->'journal_id' is distinct from 'null'::jsonb or res->'duplicate_request' is distinct from 'false'::jsonb then raise exception 'RW_OPENING_ZERO_VERIFY';end if;
 retry:=public.rw_opening_gl_post_candidate(t,b,accountant,z0);
 if retry->'duplicate_request' is distinct from 'true'::jsonb or retry->>'existing_journal_id' is distinct from j0::text then raise exception 'RW_OPENING_ZERO_REPLAY';end if;
 if (select count(*) from public.finance_accounting_journals where tenant_id=t and branch_id=b)<>4
 or (select count(*) from public.stock_movements)<>before_movements
 or not exists(select 1 from public.ingredients where id=i0 and quantity_on_hand=4 and avg_unit_cost=2.50) then raise exception 'RW_OPENING_ZERO_EFFECT';end if;
 reset role;
 if (select count(*) from public.rw_opening_gl_zero_verified_candidate where resolution_request_id=z0 and journal_id=j0)<>1 then raise exception 'RW_OPENING_ZERO_RECORD';end if;
end $writer$;
select 'RW OPENING GL VERIFIED ZERO DIFFERENCE / EXACT PRIOR JOURNAL / NO DOUBLE ALLOCATION / REPLAY PASSED (DISPOSABLE)';
select 'RW OPENING GL ZERO DIFFERENCE WITHOUT VERIFIED PRIOR BASELINE DENIED (DISPOSABLE)';
select 'RW OPENING GL POSTING / APPROVED BASELINE / LOCKED PERIOD / SIGNED DELTA / REPLAY / NO STOCK EFFECT PASSED (DISPOSABLE)';
