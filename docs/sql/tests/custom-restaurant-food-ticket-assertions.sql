do $$ begin
  if current_database() <> 'custom_restaurant_test' then raise exception 'SYNTHETIC_DATABASE_REQUIRED'; end if;
  if has_table_privilege('authenticated','public.custom_restaurant_food_tickets','SELECT') or
     has_function_privilege('anon','public.custom_restaurant_confirm_food_ticket(uuid,uuid,uuid,uuid,uuid,integer,jsonb,jsonb,uuid,integer,text,text)','EXECUTE') or
     has_function_privilege('authenticated','public.custom_restaurant_resolve_food_job(uuid,uuid,uuid,uuid,uuid,uuid,text,uuid)','EXECUTE') or
     has_table_privilege('authenticated','public.custom_restaurant_food_job_resolutions','SELECT') then
     raise exception 'PUBLIC_FOOD_TICKET_ACCESS';
  end if;
end $$;
set role service_role;
do $$
declare
  t uuid:='00000000-0000-0000-0000-000000000001';
  b uuid:='00000000-0000-0000-0000-000000000011';
  sh uuid:='00000000-0000-0000-0000-000000000031';
  o uuid:='00000000-0000-0000-0000-000000000051';
  u uuid:='00000000-0000-0000-0000-000000000099';
  pr uuid:='00000000-0000-0000-0000-000000000081';
  state jsonb;
  ctx jsonb:='{"orderNo":"SYNTHETIC-001","orderType":"dine_in","tableName":"1"}';
  result jsonb;
  original_id uuid;
  replacement_id uuid;
begin
  state:=public.custom_restaurant_food_ticket_state(t,b,sh,o);
  if state->>'revision'<>'0' or jsonb_array_length(state->'items')<>1 then raise exception 'INITIAL_STATE_INVALID'; end if;
  begin
    perform public.custom_restaurant_food_ticket_state(t,'00000000-0000-0000-0000-000000000012',sh,o);
    raise exception 'CROSS_BRANCH_READ_SUCCEEDED';
  exception when raise_exception then if SQLERRM<>'RESTAURANT_FOOD_ORDER_OUT_OF_SCOPE' then raise; end if; end;
  begin
    perform public.custom_restaurant_food_ticket_state('00000000-0000-0000-0000-000000000002',b,sh,o);
    raise exception 'CROSS_TENANT_READ_SUCCEEDED';
  exception when raise_exception then if SQLERRM<>'RESTAURANT_FOOD_ORDER_OUT_OF_SCOPE' then raise; end if; end;
  for pr in select id from public.printer_profiles where id<>'00000000-0000-0000-0000-000000000081' loop
    begin
      perform public.custom_restaurant_confirm_food_ticket(t,b,sh,o,u,0,state->'items',ctx,pr,80,'food','<html><body>food</body></html>');
      raise exception 'WRONG_PRINTER_ACCEPTED';
    exception when raise_exception then if SQLERRM<>'RESTAURANT_FOOD_PRINTER_OUT_OF_SCOPE' then raise; end if; end;
  end loop;
  pr:='00000000-0000-0000-0000-000000000081';
  result:=public.custom_restaurant_confirm_food_ticket(t,b,sh,o,u,0,state->'items',ctx,pr,80,'food','<html><body>food</body></html>');
  if result->>'revision'<>'1' or (select count(*) from public.print_jobs)<>1 then raise exception 'FIRST_CONFIRM_FAILED'; end if;
  if not exists(select 1 from public.print_jobs where order_id is null and kitchen_ticket_id is null and printer_role='receipt' and max_retry_count=1 and retry_count=0 and retry_count<max_retry_count and retry_count+1>=max_retry_count and metadata->>'request_source'='custom_restaurant_food_ticket' and not (metadata ? 'command')) then raise exception 'UNSAFE_PRINT_ROW'; end if;
  begin
    perform public.custom_restaurant_confirm_food_ticket(t,b,sh,o,u,0,state->'items',ctx,pr,80,'food','<html><body>food</body></html>');
    raise exception 'STALE_CONFIRM_ACCEPTED';
  exception when raise_exception then if SQLERRM<>'RESTAURANT_FOOD_REVISION_CONFLICT' then raise; end if; end;
  state:=public.custom_restaurant_food_ticket_state(t,b,sh,o);
  update public.order_items set quantity=2 where order_id=o;
  begin
    perform public.custom_restaurant_confirm_food_ticket(t,b,sh,o,u,1,state->'items',ctx,pr,80,'food','<html><body>food</body></html>');
    raise exception 'STALE_ITEMS_ACCEPTED';
  exception when raise_exception then if SQLERRM<>'RESTAURANT_FOOD_REVISION_CONFLICT' then raise; end if; end;
  state:=public.custom_restaurant_food_ticket_state(t,b,sh,o);
  begin
    perform public.custom_restaurant_confirm_food_ticket(t,b,sh,o,u,1,state->'items',ctx,pr,80,'food','<html><body>food</body></html>');
    raise exception 'PENDING_REPRINT_ACCEPTED';
  exception when raise_exception then if SQLERRM<>'RESTAURANT_FOOD_PREVIOUS_JOB_UNRESOLVED' then raise; end if; end;
  update public.print_jobs set status='failed';
  state:=public.custom_restaurant_food_ticket_state(t,b,sh,o);
  begin
    perform public.custom_restaurant_confirm_food_ticket(t,b,sh,o,u,1,state->'items',ctx,pr,80,'food','<html><body>food</body></html>');
    raise exception 'FAILED_REPRINT_ACCEPTED';
  exception when raise_exception then if SQLERRM<>'RESTAURANT_FOOD_PREVIOUS_JOB_UNRESOLVED' then raise; end if; end;
  original_id:=(state->>'jobId')::uuid;
  -- Only exhausted and expired terminal jobs may be inspected.
  begin
    perform public.custom_restaurant_resolve_food_job(t,b,sh,o,u,original_id,'reprint',pr);
    raise exception 'RETRYABLE_JOB_REPRINT_ACCEPTED';
  exception when raise_exception then if SQLERRM<>'RESTAURANT_FOOD_INSPECTION_STALE' then raise; end if; end;
  update public.print_jobs set retry_count=1,claim_expires_at=now()+interval '1 minute' where id=original_id;
  begin
    perform public.custom_restaurant_resolve_food_job(t,b,sh,o,u,original_id,'reprint',pr);
    raise exception 'LIVE_CLAIM_REPRINT_ACCEPTED';
  exception when raise_exception then if SQLERRM<>'RESTAURANT_FOOD_INSPECTION_STALE' then raise; end if; end;
  update public.print_jobs set claim_expires_at=null where id=original_id;
  result:=public.custom_restaurant_resolve_food_job(t,b,sh,o,u,original_id,'reprint',pr);
  replacement_id:=(result->>'jobId')::uuid;
  if replacement_id=original_id or (select count(*) from public.print_jobs)<>2 or not exists(
    select 1 from public.print_jobs j where j.id=replacement_id and j.status='pending' and j.payload_text like '%food' and j.payload_text like 'สำเนาใบอาหาร%' and j.metadata->>'payload_html' like '%สำเนาใบอาหาร%'
      and j.order_id is null and j.kitchen_ticket_id is null and j.max_retry_count=1) then raise exception 'RECOVERY_REPRINT_FAILED';end if;
  begin
    perform public.custom_restaurant_resolve_food_job(t,b,sh,o,u,original_id,'reprint',pr);
    raise exception 'STALE_RECOVERY_ACCEPTED';
  exception when raise_exception then if SQLERRM<>'RESTAURANT_FOOD_INSPECTION_STALE' then raise; end if; end;
  update public.print_jobs set status='failed',retry_count=1 where id=replacement_id;
  result:=public.custom_restaurant_resolve_food_job(t,b,sh,o,u,replacement_id,'paper_verified',null);
  state:=public.custom_restaurant_food_ticket_state(t,b,sh,o);
  if state->>'jobStatus'<>'printed' or not (state->>'paperVerified')::boolean or
    (select status from public.print_jobs where id=replacement_id)<>'failed' or
    (select count(*) from public.custom_restaurant_food_job_resolutions)<>2 then raise exception 'PAPER_INSPECTION_FAILED';end if;
  result:=public.custom_restaurant_confirm_food_ticket(t,b,sh,o,u,1,state->'items',ctx,pr,80,'extra food','<html>extra food</html>');
  if result->>'revision'<>'2' or (select count(*) from public.print_jobs)<>3 then raise exception 'NEXT_CONFIRM_FAILED'; end if;
  update public.print_jobs set status='printed';
  state:=public.custom_restaurant_food_ticket_state(t,b,sh,o);
  begin
    perform public.custom_restaurant_confirm_food_ticket(t,b,sh,o,u,2,state->'items',ctx,pr,80,'food','<html><body>food</body></html>');
    raise exception 'UNCHANGED_CONFIRM_ACCEPTED';
  exception when raise_exception then if SQLERRM<>'RESTAURANT_FOOD_NO_CHANGE' then raise; end if; end;
  update public.shifts set status='closed' where id=sh;
  begin
    perform public.custom_restaurant_food_ticket_state(t,b,sh,o);
    raise exception 'CLOSED_SHIFT_ACCEPTED';
  exception when raise_exception then if SQLERRM<>'RESTAURANT_FOOD_SHIFT_CLOSED' then raise; end if; end;
  if (select count(*) from public.print_jobs)<>3 then raise exception 'UNEXPECTED_PRINT_JOB'; end if;
end $$;
reset role;
select 'CUSTOM RESTAURANT FOOD TICKET SQL ASSERTIONS PASSED';
