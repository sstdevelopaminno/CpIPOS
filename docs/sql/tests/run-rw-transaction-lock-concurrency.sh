#!/usr/bin/env bash
set -euo pipefail
test "${PGHOST:-}" = "127.0.0.1"
test "${PGDATABASE:-}" = "rw_warehouse_test"
PSQL=(psql -X -v ON_ERROR_STOP=1)
"${PSQL[@]}" <<'SQL'
create table public.rw_lock_test_state(tenant_id uuid primary key,revoked boolean not null,history boolean not null);
insert into public.rw_lock_test_state values('00000000-0000-0000-0000-000000000001',false,false),('00000000-0000-0000-0000-000000000002',false,false);
SQL
first=""; second=""
cleanup(){ for pid in "$first" "$second"; do if [[ -n "$pid" ]]; then kill "$pid" 2>/dev/null || true; fi; done; }
trap cleanup EXIT
wait_sleep(){ local ok=0; for n in {1..50}; do if [[ "$("${PSQL[@]}" -Atc "select count(*) from pg_stat_activity where application_name='$1' and wait_event='PgSleep'")" == 1 ]]; then ok=1;break;fi;sleep .1;done;test "$ok" = 1; }
wait_lock(){ local ok=0; for n in {1..50}; do if [[ "$("${PSQL[@]}" -Atc "select count(*) from pg_stat_activity where application_name='$1' and wait_event_type='Lock' and cardinality(pg_blocking_pids(pid))>0")" == 1 ]]; then ok=1;break;fi;sleep .1;done;test "$ok" = 1; }
PGAPPNAME=rw_revoke_first "${PSQL[@]}" <<'SQL' &
begin;
select public.rw_checkout_tenant_lock_candidate('00000000-0000-0000-0000-000000000001');
update public.rw_lock_test_state set revoked=true where tenant_id='00000000-0000-0000-0000-000000000001';
select pg_sleep(8);
commit;
SQL
first=$!
wait_sleep rw_revoke_first
PGAPPNAME=rw_checkout_second "${PSQL[@]}" <<'SQL' &
begin;
select public.rw_checkout_tenant_lock_candidate('00000000-0000-0000-0000-000000000001');
do $$ begin if not(select revoked from public.rw_lock_test_state where tenant_id='00000000-0000-0000-0000-000000000001') then raise exception 'RW_REVOCATION_NOT_VISIBLE';end if;end $$;
rollback;
SQL
second=$!
wait_lock rw_checkout_second
"${PSQL[@]}" -c "begin;set local lock_timeout='1s';select public.rw_checkout_tenant_lock_candidate('00000000-0000-0000-0000-000000000002');rollback;"
wait "$first";first=""
wait "$second";second=""
PGAPPNAME=rw_writer_first "${PSQL[@]}" <<'SQL' &
begin;
select public.rw_checkout_tenant_lock_candidate('00000000-0000-0000-0000-000000000001');
update public.rw_lock_test_state set history=true where tenant_id='00000000-0000-0000-0000-000000000001';
select pg_sleep(8);
commit;
SQL
first=$!
wait_sleep rw_writer_first
PGAPPNAME=rw_purge_second "${PSQL[@]}" <<'SQL' &
begin;
select public.rw_checkout_tenant_lock_candidate('00000000-0000-0000-0000-000000000001');
do $$ begin if not(select history from public.rw_lock_test_state where tenant_id='00000000-0000-0000-0000-000000000001') then raise exception 'RW_HISTORY_NOT_VISIBLE';end if;end $$;
rollback;
SQL
second=$!
wait_lock rw_purge_second
wait "$first";first=""
wait "$second";second=""
"${PSQL[@]}" -c "drop table public.rw_lock_test_state;select 'RW COOPERATIVE TENANT LOCK CONCURRENCY PASSED';"
trap - EXIT
