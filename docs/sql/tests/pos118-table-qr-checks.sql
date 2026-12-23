-- Disposable synthetic fixture only.
create function public.fixture_qr_call(n int,u uuid default '20000000-0000-4000-8000-000000000003')
returns table(job_id uuid,job_status text,reused bool) language sql security invoker as $test$
 select * from public.enqueue_pos118_table_qr_tx(
  '20000000-0000-4000-8000-000000000002',u,'20000000-0000-4000-8000-000000000001',
  ('30000000-0000-4000-8000-'||lpad(n::text,12,'0'))::uuid,
  ('31000000-0000-4000-8000-'||lpad(n::text,12,'0'))::uuid,
  ('32000000-0000-4000-8000-'||lpad(n::text,12,'0'))::uuid,
  'TABLE-'||n,'<html>'||repeat('SYNTHETIC ',32)||'</html>');
$test$;
revoke all on function public.fixture_qr_call(int,uuid) from public,anon,authenticated;
grant execute on function public.fixture_qr_call(int,uuid) to service_role;
do $test$ begin
 if has_function_privilege('anon','public.enqueue_pos118_table_qr_tx(uuid,uuid,uuid,uuid,uuid,uuid,text,text)','execute')
 or has_function_privilege('authenticated','public.enqueue_pos118_table_qr_tx(uuid,uuid,uuid,uuid,uuid,uuid,text,text)','execute')
 or not has_function_privilege('service_role','public.enqueue_pos118_table_qr_tx(uuid,uuid,uuid,uuid,uuid,uuid,text,text)','execute')
 then raise exception 'QR RPC GRANTS INCORRECT'; end if;
end $test$;
set role service_role;
do $test$ declare a record;b record; begin
 select * into a from public.fixture_qr_call(1);
 select * into b from public.fixture_qr_call(1);
 if a.reused or not b.reused or a.job_id<>b.job_id or not public.is_pos118_table_qr_job_live(a.job_id) then raise exception 'QR DUPLICATE OR NOT LIVE'; end if;
 update public.table_bill_sessions set status='closed',closed_at=now() where id='31000000-0000-4000-8000-000000000001';
 select * into b from public.fixture_qr_call(1);
 if not b.reused or a.job_id<>b.job_id or public.is_pos118_table_qr_job_live(a.job_id) then raise exception 'QR STATUS RECOVERY OR CLOSED QR DELIVERY'; end if;
 begin perform * from public.fixture_qr_call(2,'20000000-0000-4000-8000-000000000099'); raise exception 'WRONG USER';
 exception when others then if sqlerrm<>'pos118_qr_scope_denied' then raise; end if; end;
 update public.table_qr_sessions set expires_at=clock_timestamp()-interval '1 second' where id='32000000-0000-4000-8000-000000000002';
 begin perform * from public.fixture_qr_call(2); raise exception 'EXPIRED QR ACCEPTED';
 exception when others then if sqlerrm<>'pos118_qr_table_not_open' then raise; end if; end;
 update public.print_agents set metadata=metadata||'{"app_version_code":58}'::jsonb;
 begin perform * from public.fixture_qr_call(3); raise exception 'OLD BUILD ACCEPTED';
 exception when others then if sqlerrm<>'pos118_qr_printer_unavailable' then raise; end if; end;
 update public.print_agents set metadata=metadata||'{"app_version_code":61}'::jsonb,last_seen_at=clock_timestamp();
 update public.printer_profiles set metadata=metadata-'qa59_table_qr_enabled';
 begin perform * from public.fixture_qr_call(3); raise exception 'UNAPPROVED QR ACCEPTED';
 exception when others then if sqlerrm<>'pos118_qr_printer_unavailable' then raise; end if; end;
 update public.printer_profiles set metadata=metadata||'{"qa59_table_qr_enabled":true}'::jsonb;
 if (select count(*) from public.print_jobs where metadata->>'request_source'='pos_table_qr_print')<>1 then raise exception 'REJECTED QR INSERTED'; end if;
 raise notice 'PASS: QR one durable job, status recovery, scope, expiry, old build and disabled flag';
end $test$;
reset role;
