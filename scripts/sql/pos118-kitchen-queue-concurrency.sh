#!/usr/bin/env bash
set -euo pipefail
test "${PGHOST:-}" = 127.0.0.1
test "${PGDATABASE:-}" = pos118_queue_test
p=(psql -X -v ON_ERROR_STOP=1)
tmp=$(mktemp -d)
trap 'rm -rf "$tmp"' EXIT
t=81c69db0-930a-4312-9319-80fcf61b4449
b=98845064-c288-42ad-bf7c-80185e40c90b
a=10000000-0000-4000-8000-000000000010
c=10000000-0000-4000-8000-000000000011
z=00000000-0000-0000-0000-000000000001
z2=00000000-0000-0000-0000-000000000002
"${p[@]}" -c "insert into public.orders values('$a','$t','$b','queued'),('$c','$t','$b','queued')"
"${p[@]}" >"$tmp/first.log" 2>&1 <<SQL &
begin;
insert into public.kitchen_tickets(tenant_id,branch_id,order_id,zone_id,event_key,event_type,status) values('$t','$b','$a','$z','concurrent-a','new','queued');
\! touch "$tmp/ready"
select pg_sleep(2);
commit;
SQL
writer=$!
for i in {1..70}; do test -e "$tmp/ready" && break; sleep .1; done
test -e "$tmp/ready"
"${p[@]}" -c "insert into public.kitchen_tickets(tenant_id,branch_id,order_id,zone_id,event_key,event_type,status) values('$t','$b','$c','$z','concurrent-c','new','queued')"
wait "$writer"
"${p[@]}" -c "insert into public.kitchen_tickets(tenant_id,branch_id,order_id,zone_id,event_key,event_type,status) values('$t','$b','$a','$z2','concurrent-a','new','queued')"
test "$("${p[@]}" -Atc "select count(*) from public.kitchen_tickets where event_key='concurrent-a' and queue_no=1")" = 2
test "$("${p[@]}" -Atc "select queue_no from public.kitchen_tickets where event_key='concurrent-c'")" = 2
echo 'POS118_CONCURRENT_BILLS_UNIQUE_AND_MULTI_ZONE_REUSE_PASS'
