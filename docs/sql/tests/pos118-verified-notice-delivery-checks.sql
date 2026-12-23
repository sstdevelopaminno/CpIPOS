-- Same disposable database; verified notice must remain unpaid at both gates.
set role service_role;
do $test$
declare a uuid;b uuid;c uuid;d uuid;e uuid;f uuid;claimed uuid;
begin
 select job_id into a from public.fixture_notice_call(13);
 select job_id into b from public.fixture_notice_call(14);
 select job_id into c from public.fixture_notice_call(15);
 select job_id into d from public.fixture_notice_call(16);
 select job_id into e from public.fixture_notice_call(17);
 select job_id into f from public.fixture_notice_call(18);
 if not public.is_pos118_verified_notice_job_live(a) then raise exception 'FRESH NOTICE REJECTED'; end if;
 update public.orders set status='completed',paid_total=100.25,payment_completed_at=now() where id='10000000-0000-4000-8000-000000000013';
 if public.is_pos118_verified_notice_job_live(a) then raise exception 'PAID NOTICE WAS LIVE'; end if;
 insert into public.payments(tenant_id,branch_id,order_id) values('81c69db0-930a-4312-9319-80fcf61b4449','98845064-c288-42ad-bf7c-80185e40c90b','10000000-0000-4000-8000-000000000015');
 if public.is_pos118_verified_notice_job_live(c) then raise exception 'PAYMENT RECORD WAS LIVE'; end if;
 update public.order_items set name='CHANGED AFTER ENQUEUE' where order_id='10000000-0000-4000-8000-000000000016';
 if public.is_pos118_verified_notice_job_live(d) then raise exception 'STALE ITEM WAS LIVE'; end if;
 update public.tenant_payment_accounts set updated_at=now();
 if public.is_pos118_verified_notice_job_live(e) then raise exception 'STALE ACCOUNT WAS LIVE'; end if;
 update public.tenant_payment_accounts set updated_at='2026-01-01T00:00:00Z';
 update public.shifts set status='closed',closed_at=now();
 if public.is_pos118_verified_notice_job_live(e) then raise exception 'CLOSED SHIFT WAS LIVE'; end if;
 update public.shifts set status='open',closed_at=null;
 update public.printer_profiles set metadata=metadata-'qa61_verified_payment_notice_enabled';
 if public.is_pos118_verified_notice_job_live(e) then raise exception 'DISABLED FEATURE WAS LIVE'; end if;
 update public.printer_profiles set metadata=metadata||'{"qa61_verified_payment_notice_enabled":true}'::jsonb;
 update public.print_jobs set metadata=metadata||'{"order_version":"not-a-date"}'::jsonb where id=e;
 if public.is_pos118_verified_notice_job_live(e) then raise exception 'MALFORMED NOTICE WAS LIVE'; end if;
 -- Ensure only the known valid fresh notice is eligible in this case.
 -- Prior synthetic fixtures are independent and are not removed.
 update public.orders set status='completed',paid_total=100.25,payment_completed_at=now() where id in
   ('10000000-0000-4000-8000-000000000011','10000000-0000-4000-8000-000000000014');
 update public.print_jobs set status='printed' where metadata->>'request_source'='pos_table_qr_print';
 -- More expired/closed QR rows than the candidate page must not starve a
 -- newer valid notice. Include one malformed historical QR (fail closed).
 insert into public.print_jobs(tenant_id,branch_id,order_id,printer_id,printer_role,connection_type,status,
   payload_text,payload_json,retry_count,max_retry_count,created_by,metadata,created_at)
 select j.tenant_id,j.branch_id,null,j.printer_id,j.printer_role,j.connection_type,'pending',
   j.payload_text,j.payload_json,0,1,j.created_by,case when n=1 then j.metadata||'{"table_qr_session_id":"bad-id"}'::jsonb else j.metadata end,
   now()-interval '1 day'
 from public.print_jobs j cross join generate_series(1,55) n
 where j.metadata->>'request_source'='pos_table_qr_print'
   and j.metadata->>'table_qr_session_id'='32000000-0000-4000-8000-000000000001';
 if (select count(*) from public.print_jobs where status='pending' and metadata->>'request_source'='pos_table_qr_print')<>55
 then raise exception 'STALE QR FIXTURE MISSING'; end if;

 select q.job_id into claimed from public.claim_pos118_guarded_print_jobs_v2(
   '81c69db0-930a-4312-9319-80fcf61b4449','98845064-c288-42ad-bf7c-80185e40c90b',
   '70ca36ea-cdd6-4b8d-9e9c-bd1f3491fcdd',array['02ee72c8-083f-4c6c-a101-2acddd6b5a5a'::uuid],10,45) q;
 if claimed is distinct from f then raise exception 'GUARDED LEASE DID NOT PICK ONLY CURRENT NOTICE'; end if;
 if (select count(*) from public.print_job_attempts)<>1 then raise exception 'STALE NOTICE LEASED'; end if;
 if not public.is_pos118_verified_notice_job_live(f) then raise exception 'VALID LEASE WAS NOT LIVE'; end if;
 update public.orders set status='completed',paid_total=100.25,payment_completed_at=now() where id='10000000-0000-4000-8000-000000000018';
 if public.is_pos118_verified_notice_job_live(f) then raise exception 'PAID AFTER LEASE WAS LIVE'; end if;
 begin
   perform * from public.claim_pos118_guarded_print_jobs_v2('81c69db0-930a-4312-9319-80fcf61b4449','98845064-c288-42ad-bf7c-80185e40c90b',
     '00000000-0000-0000-0000-000000000001',array['02ee72c8-083f-4c6c-a101-2acddd6b5a5a'::uuid],10,45);
   raise exception 'FOREIGN AGENT ACCEPTED';
 exception when others then if sqlerrm<>'pos118_private_claim_scope_denied' then raise; end if; end;
 raise notice 'PASS: stale payment notice withheld before lease and after lease; 55 expired/invalid QR rows do not starve active notice; one attempt';
end;
$test$;
select * from public.fixture_notice_call(19);
reset role;
