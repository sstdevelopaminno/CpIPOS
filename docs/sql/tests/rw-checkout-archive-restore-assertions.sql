\ir ../rw-checkout-archive-restore-candidate.sql
set local role service_role;
do $test$ declare t uuid:='00000000-0000-0000-0000-000000000001';b uuid:='00000000-0000-0000-0000-000000000011';a uuid:='00000000-0000-0000-0000-000000000031';acc uuid:='00000000-0000-0000-0000-000000000032';req uuid:='00000000-0000-0000-0000-0000000009a3';cash_req uuid:='00000000-0000-0000-0000-0000000009c1';x jsonb;y jsonb;z jsonb;n bigint;
begin
 select count(*) into n from public.finance_accounting_journals;
 x:=rw_archive_test_private.build_manifest(t,b,acc,req);
 if not(x->'manifest' @> '{"quote":{"rows":1},"payments":{"rows":2},"tax_invoice":{"rows":1},"gl_lines":{"rows":6},"print_requests":{"rows":4},"transfer_use":{"rows":1}}') then raise exception 'RW_ARCHIVE_MANIFEST_COUNTS';end if;
 if x is distinct from rw_archive_test_private.build_manifest(t,b,acc,req) then raise exception 'RW_ARCHIVE_NONDETERMINISTIC';end if;
 y:=rw_archive_test_private.restore_staging(t,b,acc,req,x);
 if not(y @> '{"sectionCount":25,"duplicate":false,"businessRestore":false,"purgeAuthorized":false}') then raise exception 'RW_ARCHIVE_RESTORE_RESULT';end if;
 if not(rw_archive_test_private.restore_staging(t,b,acc,req,x) @> '{"duplicate":true}') then raise exception 'RW_ARCHIVE_REPLAY';end if;
 z:=jsonb_set(x,'{sections,payments}','[]');
 begin perform rw_archive_test_private.restore_staging(t,b,acc,req,z);raise exception 'EXPECTED_FAILURE';exception when others then if sqlerrm<>'RW_ARCHIVE_CONTENT_MISMATCH' then raise;end if;end;
 -- Recalculate all altered checksums; source equality must still deny.
 z:=jsonb_set(z,'{manifest,payments}',jsonb_build_object('rows',0,'sha256',encode(sha256(convert_to('[]','UTF8')),'hex')));
 z:=(z-'archiveHash')||jsonb_build_object('archiveHash',encode(sha256(convert_to((z-'archiveHash')::text,'UTF8')),'hex'));
 begin perform rw_archive_test_private.restore_staging(t,b,acc,req,z);raise exception 'EXPECTED_FAILURE';exception when others then if sqlerrm<>'RW_ARCHIVE_CONTENT_MISMATCH' then raise;end if;end;
 begin perform rw_archive_test_private.build_manifest(t,b,a,req);raise exception 'EXPECTED_FAILURE';exception when others then if sqlerrm<>'finance_accounting_actor_forbidden' then raise;end if;end;
 begin perform rw_archive_test_private.restore_staging(t,b,acc,cash_req,x);raise exception 'EXPECTED_FAILURE';exception when others then if sqlerrm<>'RW_ARCHIVE_CONTENT_MISMATCH' then raise;end if;end;
 z:=rw_archive_test_private.build_manifest(t,b,acc,cash_req);
 if not(z->'manifest' @> '{"payments":{"rows":1},"tax_invoice":{"rows":0},"gl_lines":{"rows":0},"transfer_use":{"rows":0}}') then raise exception 'RW_ARCHIVE_CASH_COUNTS';end if;
 perform rw_archive_test_private.restore_staging(t,b,acc,cash_req,z);
 if has_table_privilege('service_role','rw_archive_test_private.restored_rows','insert') or has_function_privilege('authenticated','rw_archive_test_private.restore_staging(uuid,uuid,uuid,uuid,jsonb)','execute') then raise exception 'RW_ARCHIVE_ACL';end if;
 if (select count(*) from public.finance_accounting_journals)<>n or (select quantity_on_hand from public.ingredients where id='00000000-0000-0000-0000-000000000051')<>6 then raise exception 'RW_ARCHIVE_SIDE_EFFECT';end if;
end $test$;
reset role;
select 'RW ARCHIVE MANIFEST / QUARANTINED STAGING RESTORE PASSED';
