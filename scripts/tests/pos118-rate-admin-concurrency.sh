#!/usr/bin/env bash
set -euo pipefail
# Must be called on the dedicated synthetic CI database.
test "${PGDATABASE:-}" = "pos118_choice_rate_test"
t=81c69db0-930a-4312-9319-80fcf61b4449
b=98845064-c288-42ad-bf7c-80185e40c90b
session=00000000-0000-4000-8000-000000000002
flat=f17d5446-abdf-4ad2-a64e-c02c4df7acc2
psql -v ON_ERROR_STOP=1 -q <<SQL
begin;
insert into public.orders(tenant_id,branch_id,status,order_type) values(gen_random_uuid(),gen_random_uuid(),'queued','dine_in');
do \$\$ begin
 if exists(select 1 from pg_locks where pid=pg_backend_pid() and locktype='advisory') then raise exception 'Other branch took POS118 lock'; end if;
end \$\$;
rollback;
SQL
# Start an uncommitted order on a separate connection. Its row is intentionally
# invisible to the rate editor, but the order trigger holds the shared lock.
psql -v ON_ERROR_STOP=1 -q <<SQL &
begin;
insert into public.orders(tenant_id,branch_id,status,order_type) values('$t','$b','queued','dine_in');
select pg_sleep(4);
rollback;
SQL
writer=$!
trap 'kill "$writer" 2>/dev/null || true' EXIT
found=0
for _ in {1..40}; do
  if [[ "$(psql -Atqc "select exists(select 1 from pg_locks where database=(select oid from pg_database where datname=current_database()) and locktype='advisory' and mode='ShareLock' and granted)")" = t ]]; then found=1; break; fi
  sleep 0.1
done
test "$found" = 1
psql -v ON_ERROR_STOP=1 -q <<SQL
do \$\$ begin
 begin
  perform public.pos118_existing_choice_rate_v1('$session','$flat',true,2000,1250);
  raise exception 'Editor did not reject an uncommitted order';
 exception when others then
  if sqlerrm<>'RATE_OPEN_ORDERS' then raise; end if;
 end;
end \$\$;
SQL
wait "$writer"
trap - EXIT
# Once the order rolls back the same edit can succeed, and the locking path
# should not change the first portion, stored bill or stock data.
psql -v ON_ERROR_STOP=1 -q <<SQL
do \$\$ begin
 if public.pos118_existing_choice_rate_v1('$session','$flat',true,1300,1250) is distinct from 1300 then raise exception 'Price did not update after rollback'; end if;
end \$\$;
SQL
