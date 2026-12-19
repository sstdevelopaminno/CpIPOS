#!/usr/bin/env bash
set -euo pipefail
test "$PGHOST" = 127.0.0.1
test "$PGDATABASE" = rw_warehouse_test
# Two distinct authenticated inventory sessions and independent transactions.
b=00000000-0000-0000-0000-000000000011
p=00000000-0000-0000-0000-000000000041
r1=00000000-0000-4000-8000-000000009001
r2=00000000-0000-4000-8000-000000009002
worker() {
 psql -X -v ON_ERROR_STOP=1 -c "begin; set local role service_role; select public.rw_inventory_count_adjust_v1('$b',repeat('$1',64),'$p','$2',$3); select pg_sleep(0.5); commit;"
}
worker a "$r1" 3 & one=$!
worker c "$r2" 4 & two=$!
status=0
wait "$one" || status=1
wait "$two" || status=1
test "$status" = 0
psql -X -v ON_ERROR_STOP=1 <<'SQL'
set role service_role;
do $verify$
declare b uuid:='00000000-0000-0000-0000-000000000011'; p uuid:='00000000-0000-0000-0000-000000000041'; r jsonb;
begin
 if public.rw_inventory_lookup_v1(b,repeat('a',64),'A')->>'quantity' is distinct from '19' then raise exception 'RW_CONCURRENT_LOST_UPDATE';end if;
 r:=public.rw_inventory_count_adjust_v1(b,repeat('a',64),p,'00000000-0000-4000-8000-000000009001',3);
 if r->>'duplicateRequest' is distinct from 'true' then raise exception 'RW_CONCURRENT_REPLAY';end if;
 if public.rw_inventory_lookup_v1(b,repeat('c',64),'A')->>'quantity' is distinct from '19' then raise exception 'RW_CONCURRENT_DUPLICATE_WRITE';end if;
 if (select count(distinct actor_id) from public.rw_warehouse_commands where request_id in ('00000000-0000-4000-8000-000000009001','00000000-0000-4000-8000-000000009002'))<>2 then raise exception 'RW_CONCURRENT_ACTOR_ATTRIBUTION';end if;
end $verify$;
select 'RW_INVENTORY_TWO_WORKER_CONCURRENT_REPLAY_PASS';
SQL
