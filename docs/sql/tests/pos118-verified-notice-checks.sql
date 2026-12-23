create function public.fixture_notice_call(p_n integer,p_amount numeric default 100.25,p_user uuid default '20000000-0000-4000-8000-000000000003')
returns table(job_id uuid,job_status text,reused boolean) language sql security invoker as $$
 select n.* from public.fixture_notice_snapshots s
 cross join lateral public.enqueue_pos118_verified_notice_tx(
 '20000000-0000-4000-8000-000000000002',p_user,'20000000-0000-4000-8000-000000000001',
 s.id,s.updated_at,s.order_no,p_amount,0,0,null,null,s.items,'20000000-0000-4000-8000-000000000004',
 '2026-01-01T00:00:00Z',repeat('TEST ONLY NO PAYMENT ',15)) n
 where s.id=('10000000-0000-4000-8000-'||lpad(p_n::text,12,'0'))::uuid
$$;
-- Verify grants before invoking; no browser-callable RPC.
do $test$
declare signature text := 'public.enqueue_pos118_verified_notice_tx(uuid,uuid,uuid,uuid,timestamptz,text,numeric,numeric,numeric,uuid,text,jsonb,uuid,timestamptz,text)';
begin
 if has_function_privilege('anon',signature,'execute') or has_function_privilege('authenticated',signature,'execute')
   or not has_function_privilege('service_role',signature,'execute') then raise exception 'BAD RPC GRANTS'; end if;
end $test$;
set role service_role;
do $test$
declare a record; b record; j public.print_jobs%rowtype;
begin
 select * into a from public.fixture_notice_call(1);
 select * into b from public.fixture_notice_call(1);
 if a.job_id is null or a.reused or not b.reused or a.job_id<>b.job_id then raise exception 'DUPLICATE GUARD FAILED'; end if;
 select * into j from public.print_jobs where id=a.job_id;
 if j.metadata->>'request_source'<>'pos118_verified_payment_notice' or j.metadata->>'copy_count'<>'1'
    or j.metadata->>'routing_purpose'<>'payment_slip' or j.max_retry_count<>1
    or j.payload_json->>'order_id'<>j.order_id::text then raise exception 'BAD CLAIM CONTRACT'; end if;
 update public.orders set status='completed',paid_total=100.25,payment_completed_at=now() where id=j.order_id;
 update public.printer_profiles set enabled=false;
 select * into b from public.fixture_notice_call(1);
 if not b.reused or a.job_id<>b.job_id then raise exception 'REOPEN DOES NOT RECOVER STATUS'; end if;
 update public.printer_profiles set enabled=true;
 raise notice 'PASS: one immutable queued job, status-only recovery after payment and disabled profile';
end $test$;
-- Each failing call checks exact error and absence of a queue write.
do $test$
begin
 begin
   perform * from public.fixture_notice_call(2,1);
   raise exception 'WRONG AMOUNT ACCEPTED';
 exception when others then if sqlerrm<>'pos118_notice_snapshot_changed' then raise; end if; end;
 begin
   perform * from public.fixture_notice_call(2,100.25,'20000000-0000-4000-8000-000000000099');
   raise exception 'WRONG USER ACCEPTED';
 exception when others then if sqlerrm<>'pos118_notice_scope_denied' then raise; end if; end;
 update public.order_items set name='MUTATED' where order_id='10000000-0000-4000-8000-000000000003';
 begin
   perform * from public.fixture_notice_call(3);
   raise exception 'STALE ITEMS ACCEPTED';
 exception when others then if sqlerrm<>'pos118_notice_snapshot_changed' then raise; end if; end;
 insert into public.payments(tenant_id,branch_id,order_id) values('81c69db0-930a-4312-9319-80fcf61b4449','98845064-c288-42ad-bf7c-80185e40c90b','10000000-0000-4000-8000-000000000004');
 begin
   perform * from public.fixture_notice_call(4);
   raise exception 'PAYMENT RECORD ACCEPTED';
 exception when others then if sqlerrm<>'pos118_notice_snapshot_changed' then raise; end if; end;
 update public.orders set updated_at=now() where id='10000000-0000-4000-8000-000000000005';
 begin
   perform * from public.fixture_notice_call(5);
   raise exception 'STALE VERSION ACCEPTED';
 exception when others then if sqlerrm<>'pos118_notice_snapshot_changed' then raise; end if; end;
 update public.tenant_payment_accounts set updated_at=now();
 begin
   perform * from public.fixture_notice_call(6);
   raise exception 'STALE ACCOUNT ACCEPTED';
 exception when others then if sqlerrm<>'pos118_notice_payment_account_unverified' then raise; end if; end;
 update public.tenant_payment_accounts set updated_at='2026-01-01T00:00:00Z';
 update public.print_agents set status='blocked';
 begin
   perform * from public.fixture_notice_call(7);
   raise exception 'BLOCKED AGENT ACCEPTED';
 exception when others then if sqlerrm<>'pos118_notice_printer_unavailable' then raise; end if; end;
 update public.print_agents set status='active',last_seen_at=clock_timestamp();
 update public.printer_profiles set metadata=metadata-'qa60_cutter_calibrated';
 begin
   perform * from public.fixture_notice_call(8);
   raise exception 'UNCALIBRATED CUTTER ACCEPTED';
 exception when others then if sqlerrm<>'pos118_notice_printer_unavailable' then raise; end if; end;
 update public.printer_profiles set metadata=metadata||'{"qa60_cutter_calibrated":true}'::jsonb;
 update public.printer_device_assignments set copies=2;
 begin
   perform * from public.fixture_notice_call(9);
   raise exception 'MULTIPLE COPIES ACCEPTED';
 exception when others then if sqlerrm<>'pos118_notice_printer_unavailable' then raise; end if; end;
 update public.printer_device_assignments set copies=1;
 if (select count(*) from public.print_jobs)<>1 then raise exception 'REJECTED CALL INSERTED JOB'; end if;
 raise notice 'PASS: wrong scope, stale amount/items/order/account, paid, blocked, uncalibrated, multi-copy all rejected';
end $test$;

do $test$
declare legacy_id uuid; a record;
begin
 insert into public.print_jobs(tenant_id,branch_id,order_id,printer_id,printer_role,connection_type,status,payload_text,payload_json,retry_count,max_retry_count,metadata)
 values('81c69db0-930a-4312-9319-80fcf61b4449','98845064-c288-42ad-bf7c-80185e40c90b',
 '10000000-0000-4000-8000-000000000010','684da171-58d4-40b8-a298-74bc14676693','receipt','BLUETOOTH_BRIDGE','printing',
 'TEST','{}',0,1,'{"request_source":"pos_payment_notice","routing_runtime_device_code":"POS-118"}') returning id into legacy_id;
 select * into a from public.fixture_notice_call(10);
 if not a.reused or a.job_id<>legacy_id or a.job_status<>'printing' then raise exception 'LEGACY REPLAY'; end if;
 raise notice 'PASS: legacy unknown/printing job remains status-only';
end $test$;
reset role;
