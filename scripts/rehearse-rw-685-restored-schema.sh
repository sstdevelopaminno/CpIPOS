#!/usr/bin/env bash
# Local-only rollback rehearsal; no production connection, DDL or migration-history writes.
# Requires an independently restored trusted schema-only dump, PostgreSQL 17 and
# a native local Unix socket (WSL/Linux/macOS); do not point at a tunnel or proxy.
# This verifies the dormant installation only, never operational activation.
set -euo pipefail
umask 077
unset PGHOST PGHOSTADDR PGDATABASE PGSERVICE PGSERVICEFILE PGOPTIONS PGPASSWORD PGPASSFILE PGUSER DATABASE_URL SUPABASE_ACCESS_TOKEN SUPABASE_DB_PASSWORD SUPABASE_PROJECT_ID
export PGCONNECT_TIMEOUT=5
cd "$(git rev-parse --show-toplevel)"
expected="608ac65212bf4fb46646b8c22e0d08f9bc5059b5"
# This separate operator branch may add scripts, but the SQL must be identical
# to the green release HEAD, including files not used directly by this script.
git cat-file -e "$expected^{commit}"
git diff --exit-code "$expected" -- supabase/migrations docs/sql
socket="${RW_LOCAL_PGSOCKET:-/var/run/postgresql}"
port="${RW_LOCAL_PGPORT:-54322}"
owner="${RW_LOCAL_PGUSER:-postgres}"
[[ "$socket" = /* && "$port" =~ ^[0-9]+$ && -S "$socket/.s.PGSQL.$port" ]] || { echo 'REFUSE: native local PostgreSQL socket required' >&2; exit 2; }
db=rw_production_rehearsal
p=(psql -X -w -h "$socket" -p "$port" -U "$owner" -d "$db" -v ON_ERROR_STOP=1)
d=(pg_dump -w -h "$socket" -p "$port" -U "$owner" -d "$db" --schema-only)
marker="$("${p[@]}" -Atc "select current_database() || ':' || coalesce(shobj_description(oid,'pg_database'),'') from pg_database where datname=current_database() and inet_server_addr() is null and current_setting('server_version_num')::integer/10000=17")"
[[ "$marker" = 'rw_production_rehearsal:CPI_RW_DISPOSABLE_SCHEMA_ONLY' ]] || { echo 'REFUSE: target is not marked disposable PG17 over Unix socket' >&2; exit 3; }
"${p[@]}" -Atq <<'SQL'
do $guard$ declare r record; populated boolean;
begin
 if to_regclass('auth.users') is null or to_regclass('public.tenants') is null then raise exception 'SCHEMA_BASELINE_REQUIRED';end if;
 for r in select n.nspname,c.relname from pg_class c join pg_namespace n on n.oid=c.relnamespace
 where n.nspname in ('public','app','auth') and c.relkind in ('r','p') and not exists(select 1 from pg_depend d where d.classid='pg_class'::regclass and d.objid=c.oid and d.deptype='e') loop
   execute format('select exists(select 1 from %I.%I)',r.nspname,r.relname) into populated;
   if populated then raise exception 'REFUSE_NONEMPTY_BASELINE:%.%',r.nspname,r.relname;end if;
 end loop;
end $guard$;
SQL
tmp="$(mktemp -d)"
trap 'rm -rf -- "$tmp"' EXIT
export RW_REHEARSAL_SQL="$tmp/rehearsal.sql"
preflight=docs/sql/release/rw-canonical-production-preflight.sql
"${p[@]}" -At -F '|' -f "$preflight" > "$tmp/preflight"
test "$(wc -l < "$tmp/preflight" | tr -d ' ')" = 20
test "$(grep -c '|PASS|' "$tmp/preflight")" = 20
dump_schema() {
  "${d[@]}" | python3 -c 'import sys; sys.stdout.writelines(l for l in sys.stdin if not l.startswith((chr(92)+"restrict ",chr(92)+"unrestrict ")))'
}
dump_schema > "$tmp/before.sql"
echo "BASELINE_SCHEMA_SHA256=$(sha256sum "$tmp/before.sql" | cut -d' ' -f1)"
python3 - <<'PY'
from pathlib import Path
import os
migrations=Path('supabase/migrations')
names=['20261203160836_rw_checkout_foundation_dormant.sql','20261203162532_rw_checkout_cash_rpc_dormant.sql','20261205112954_rw_financial_foundation_dormant.sql','20261205112955_rw_fiscal_foundation_dormant.sql','20261205144724_rw_recovery_rpc_dormant.sql']
parts=['begin;\n']
for i,name in enumerate(names):
    data=(migrations/name).read_text()
    # Normalize only the transaction delimiters of A3–A5 so the
    # whole rehearsal has exactly one outer transaction.
    if i>=2:
        assert data.startswith('begin;\n') and data.endswith('commit;\n')
        data=data[len('begin;\n'):-len('commit;\n')]
    parts.append(data+'\n')
for name in ['rw-finance-accountant-authorization.sql','rw-ap-operational-writer.sql','rw-ap-payment-writer.sql','rw-ap-scoped-vat-authorization.sql','rw-ap-verified-admission.sql','rw-ap-operational-api.sql']:
    parts.append((Path('docs/sql/release')/name).read_text()+'\n')
Path(os.environ['RW_REHEARSAL_SQL']).write_text(''.join(parts))
PY
cat >> "$RW_REHEARSAL_SQL" <<'SQL'
do $verify$
declare n text; oid_table oid; r text; ct bigint;
begin
  foreach n in array array['public.rw_checkout_release','public.rw_checkout_quotes','public.rw_checkout_quote_lines','public.rw_checkout_tenders','public.rw_checkout_transfer_uses','public.rw_checkout_document_identity','app.rw_cash_price_permits_v1','public.rw_input_vat_evidence_candidate','public.rw_ap_gl_mapping','public.rw_ap_finance_review','public.rw_ap_gl_links','public.rw_native_vat_evidence_candidate_v1','public.rw_fiscal_issuance_candidate_v1','public.rw_cash_intents_v1','public.rw_cash_cancel_audit_v1','public.rw_cash_resolution_audit_v1','public.rw_cash_reversal_review_v1','app.rw_ap_bank_evidence_v1','app.rw_ap_release_v1'] loop
    select oid into strict oid_table from pg_class where oid=to_regclass(n) and relrowsecurity;
    execute format('select count(*) from %s',oid_table::regclass) into ct;
    if ct<>0 then raise exception 'REHEARSAL_NOT_EMPTY:%',n;end if;
    foreach r in array array['anon','authenticated','service_role'] loop
      if has_table_privilege(r,oid_table,'INSERT,UPDATE,DELETE,TRUNCATE,REFERENCES,TRIGGER') or has_any_column_privilege(r,oid_table,'INSERT,UPDATE,REFERENCES') then raise exception 'REHEARSAL_WRITE_ACL:%:%',n,r;end if;
    end loop;
  end loop;
  if (select count(*) from pg_constraint where convalidated and pg_get_expr(conbin,conrelid)='false' and conname in ('rw_checkout_install_empty_fence','rw_financial_install_empty_fence','rw_native_vat_evidence_empty_fence','rw_fiscal_issuance_candidate_empty_fence','rw_recovery_install_empty_fence','rw_ap_release_empty_fence'))<>12 then
    raise exception 'REHEARSAL_FENCE_COUNT';
  end if;
  if (select count(*) from pg_proc p join pg_namespace n on n.oid=p.pronamespace where n.nspname='public' and p.proname like 'rw_ap_api_%')<>6 then raise exception 'REHEARSAL_API_COUNT';end if;
  if exists(select 1 from pg_proc p join pg_namespace n on n.oid=p.pronamespace where n.nspname='public' and (p.proname like 'rw_ap_api_%' or p.proname in ('rw_checkout_cash_v1','rw_cash_register_intent_v1','rw_cash_reconcile_atomic_v1','rw_cash_pending_v1','rw_cash_ack_paid_v1','rw_cash_cancel_uncommitted_v1','rw_cash_request_reversal_v1','rw_cash_compensation_plan_v1')) and (has_function_privilege('anon',p.oid,'EXECUTE') or has_function_privilege('authenticated',p.oid,'EXECUTE') or has_function_privilege('service_role',p.oid,'EXECUTE'))) then raise exception 'REHEARSAL_RPC_ACL';end if;
  if not exists(select 1 from pg_constraint where conrelid='public.rw_supplier_invoices'::regclass and convalidated and pg_get_expr(conbin,conrelid)='(tax_minor = 0)') then raise exception 'REHEARSAL_VAT_GUARD';end if;
  raise notice 'RW_A1_A5_AND_AP_DORMANT_COMBINED_INSTALL_PASS: 19 empty RLS relations, 12 empty fences, 6 AP API wrappers, revoked writer access';
end $verify$;
rollback;
SQL
"${p[@]}" -f "$RW_REHEARSAL_SQL"
dump_schema > "$tmp/after.sql"
cmp -s "$tmp/before.sql" "$tmp/after.sql" || { echo 'ROLLBACK_SCHEMA_MISMATCH' >&2; exit 4; }
"${p[@]}" -At -F '|' -f "$preflight" > "$tmp/postflight"
cmp -s "$tmp/preflight" "$tmp/postflight"
echo 'RW_COMBINED_RESTORED_SCHEMA_ROLLBACK_PASS'
echo 'Requires independent provenance verification of the schema-only restore. No activation or history changes.'
