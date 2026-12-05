#!/usr/bin/env bash
# A1/A2 transaction rehearsal on a separately restored, disposable PostgreSQL 17 database.
# Never run against a hosted endpoint, a forwarded production port, or real customer data.
# Requires a trusted schema-only restore and a local DB owner who has set the database comment:
#   COMMENT ON DATABASE rw_production_rehearsal IS 'CPI_RW_DISPOSABLE_SCHEMA_ONLY';
# This script does not provision infrastructure, copy data, or change migration history.
set -euo pipefail
unset PGHOST PGHOSTADDR PGDATABASE PGSERVICE PGSERVICEFILE PGOPTIONS DATABASE_URL SUPABASE_ACCESS_TOKEN SUPABASE_DB_PASSWORD SUPABASE_PROJECT_ID
export PGCONNECT_TIMEOUT=5
root="$(git rev-parse --show-toplevel)"
cd "$root"
port="${RW_LOCAL_PGPORT:-54322}"
[[ "$port" =~ ^[0-9]+$ ]] || exit 2
psql_cmd=(psql -X -w -h 127.0.0.1 -p "$port" -d rw_production_rehearsal -v ON_ERROR_STOP=1)
preflight=docs/sql/release/rw-canonical-production-preflight.sql
a1=supabase/migrations/20261203160836_rw_checkout_foundation_dormant.sql
a2=supabase/migrations/20261203162532_rw_checkout_cash_rpc_dormant.sql
# Verify the actual target. These safeguards are additional to, not a substitute for,
# independently verifying that the local server is not a tunnel to a hosted database.
marker="$("${psql_cmd[@]}" -Atc "select current_database() || ':' || coalesce(shobj_description(oid,'pg_database'),'') from pg_database where datname=current_database()")"
[[ "$marker" == "rw_production_rehearsal:CPI_RW_DISPOSABLE_SCHEMA_ONLY" ]] || { echo "REFUSE: missing disposable database marker" >&2; exit 3; }
check_preflight() {
  local result
  result="$("${psql_cmd[@]}" -At -F '|' -f "$preflight")"
  printf '%s\n' "$result"
  [[ "$(printf '%s\n' "$result" | wc -l | tr -d ' ')" == 20 ]]
  [[ "$(printf '%s\n' "$result" | awk -F '|' '$2=="PASS"{n++} END{print n+0}')" == 20 ]]
}
check_preflight
cmp docs/sql/release/rw-checkout-foundation-install.sql "$a1"
cmp docs/sql/release/rw-checkout-cash-rpc-install.sql "$a2"
printf 'Exact rehearsal HEAD: %s\n' "$(git rev-parse HEAD)"
sha256sum "$a1" "$a2"
# One connection, one transaction. Any SQL failure closes the connection and
# rolls back all DDL. Even a successful rehearsal deliberately ROLLBACKs.
{
  printf 'BEGIN;\n'
  cat "$a1" "$a2"
  cat <<'SQL'

do $postflight$
declare n text; c oid; r text; k text; ct bigint; hit text;
begin
 foreach n in array array['rw_checkout_release','rw_checkout_quotes','rw_checkout_quote_lines','rw_checkout_tenders','rw_checkout_transfer_uses','rw_checkout_document_identity'] loop
  select oid into strict c from pg_class where oid=to_regclass('public.'||n) and relrowsecurity;
  execute format('select count(*) from public.%I',n) into ct;
  if ct<>0 or not has_table_privilege('service_role',c,'SELECT') then raise exception 'RW_POSTFLIGHT_FOUNDATION:%',n; end if;
  foreach r in array array['anon','authenticated','service_role'] loop
   if has_table_privilege(r,c,'INSERT,UPDATE,DELETE,TRUNCATE,REFERENCES,TRIGGER') or has_any_column_privilege(r,c,'INSERT,UPDATE,REFERENCES') then raise exception 'RW_POSTFLIGHT_WRITE:%:%',n,r; end if;
   if r<>'service_role' and (has_table_privilege(r,c,'SELECT') or has_any_column_privilege(r,c,'SELECT')) then raise exception 'RW_POSTFLIGHT_READ:%:%',n,r; end if;
  end loop;
 end loop;
 if not exists(select 1 from pg_class where oid=to_regclass('app.rw_cash_price_permits_v1') and relrowsecurity) then raise exception 'RW_PERMIT_RLS_MISSING';end if;
 if exists(select 1 from app.rw_cash_price_permits_v1) then raise exception 'RW_PERMIT_NOT_EMPTY';end if;
 foreach r in array array['anon','authenticated','service_role'] loop
  if has_table_privilege(r,'app.rw_cash_price_permits_v1','SELECT,INSERT,UPDATE,DELETE,TRUNCATE,REFERENCES,TRIGGER') or has_any_column_privilege(r,'app.rw_cash_price_permits_v1','SELECT,INSERT,UPDATE,REFERENCES') then raise exception 'RW_PERMIT_ACL:%',r;end if;
  if has_function_privilege(r,'public.rw_checkout_cash_v1(uuid,uuid,uuid,uuid,uuid,jsonb,bigint,bigint,text,uuid,text)','EXECUTE') then raise exception 'RW_CASH_EXECUTE:%',r;end if;
 end loop;
 begin
  insert into public.rw_checkout_release(tenant_id,branch_id,approval_ref,approved_by)
  values('00000000-0000-4000-8000-000000000001','00000000-0000-4000-8000-000000000002','SYNTHETIC-LOCAL-ONLY','00000000-0000-4000-8000-000000000003');
  raise exception 'RW_EMPTY_FENCE_ACCEPTED_INSERT';
 exception when check_violation then
  get stacked diagnostics hit=CONSTRAINT_NAME;
  if hit is distinct from 'rw_checkout_install_empty_fence' then raise;end if;
 end;
 raise notice 'RW_DORMANT_POSTFLIGHT_PASS';
end $postflight$;
ROLLBACK;
SQL
} | "${psql_cmd[@]}" -f -
# The original six fingerprints and absence checks must return after rollback.
check_preflight
echo "RW A1/A2 DORMANT DDL REHEARSAL PASS; rollback verified. NOT a release or full-schema business UAT."
