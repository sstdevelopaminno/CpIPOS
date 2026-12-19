#!/usr/bin/env bash
# Local disposable fixture only; never connect to a deployed database.
set -euo pipefail
cd "$(git rev-parse --show-toplevel)"
test "$PGHOST" = 127.0.0.1
test "$PGPORT" = 5432
test "$PGDATABASE" = custom_restaurant_test
unset PGHOSTADDR PGSERVICE PGSERVICEFILE PGOPTIONS DATABASE_URL SUPABASE_ACCESS_TOKEN SUPABASE_DB_PASSWORD SUPABASE_PROJECT_ID
psql -XAt -v ON_ERROR_STOP=1 -c "select case when current_database()='custom_restaurant_test' and inet_server_addr() is not null and current_setting('server_version_num')::int/10000=17 and not exists(select 1 from pg_tables where schemaname='public') then 1 else 0 end" | grep -qx 1
work="$(mktemp -d)"
trap 'rm -rf "$work"' EXIT
python3 scripts/package-custom-restaurant-migration.py --emit "$work/package.sql"
python3 - "$work" <<'PY'
from pathlib import Path
import sys
work = Path(sys.argv[1])
source = Path("docs/sql/tests/custom-restaurant-writer-fixture.sql").read_text()
# The staged test fixture seeds new tables and an entitlement after phase 2.
# For the full install only, omit these exact three seed statements, leaving all
# legacy table definitions, routines, grants and triggers unchanged. Fail if
# fixture drift makes this transformation ambiguous.
seed = [
    "update public.custom_restaurant_ingredient_choices set is_choice=true,extra_price_satang=500,revision=4;\n",
    ("insert into public.custom_restaurant_ingredient_choices(tenant_id,branch_id,ingredient_id,is_choice,extra_price_satang,updated_by)\n"
     " values('00000000-0000-0000-0000-000000000001','00000000-0000-0000-0000-000000000011','00000000-0000-0000-0000-000000000024',true,700,'00000000-0000-0000-0000-000000000099');\n"),
    "insert into public.tenant_feature_subscriptions values('00000000-0000-0000-0000-000000000001','00000000-0000-0000-0000-000000000011','custom_restaurant_franchise',true);\n",
]
for statement in seed:
    assert source.count(statement) == 1
    source = source.replace(statement, "", 1)
(work / "legacy-fixture.sql").write_text(source)
payload = (work / "package.sql").read_bytes()
assert payload.endswith(b"\ncommit;\n")
(work / "rollback.sql").write_bytes(payload[:-len(b"commit;\n")] + b"rollback;\n")
PY
psql -X -v ON_ERROR_STOP=1 -f docs/sql/tests/custom-restaurant-ingredient-fixture.sql
psql -X -v ON_ERROR_STOP=1 -f docs/sql/tests/custom-restaurant-food-ticket-fixture.sql
psql -X -v ON_ERROR_STOP=1 -f "$work/legacy-fixture.sql"
# pg_dump's \restrict / \unrestrict values are intentionally random.
snapshot() {
  test -n "$RESTAURANT_PG_CONTAINER"
  docker exec "$RESTAURANT_PG_CONTAINER" pg_dump -U postgres --no-owner --no-comments "$PGDATABASE" | sed '/^\\restrict /d; /^\\unrestrict /d'
}
snapshot > "$work/before.sql"
psql -X -v ON_ERROR_STOP=1 -f "$work/rollback.sql"
snapshot > "$work/after.sql"
cmp "$work/before.sql" "$work/after.sql"
echo 'RESTAURANT_ATOMIC_ROLLBACK_SYNTHETIC_PASS'
psql -X -v ON_ERROR_STOP=1 -f "$work/package.sql"
psql -X -v ON_ERROR_STOP=1 <<'SQL'
do $check$ begin
  if exists(select 1 from public.tenant_feature_subscriptions where feature_code='custom_restaurant_franchise') then
    raise exception 'UNEXPECTED_ACTIVATION';
  end if;
  if not exists(select 1 from public.package_feature_catalog where code='custom_restaurant_franchise' and not included_by_default and default_monthly_price=0) then
    raise exception 'UNEXPECTED_CATALOG';
  end if;
  if not exists(select 1 from storage.buckets where id='custom-restaurant-ingredient-media' and not public and file_size_limit=131072) then
    raise exception 'UNEXPECTED_BUCKET';
  end if;
  if not exists(select 1 from public.custom_restaurant_writer_release_guard where version=1) or
     not exists(select 1 from public.custom_restaurant_checkout_release_guard where version=1) then
    raise exception 'INCOMPLETE_INSTALL';
  end if;
  if has_table_privilege('authenticated','public.custom_restaurant_order_state','INSERT') or
     has_function_privilege('anon','public.custom_restaurant_complete_payment_v1(uuid,uuid,uuid,uuid,jsonb,text,integer)','EXECUTE') then
    raise exception 'UNEXPECTED_PUBLIC_ACCESS';
  end if;
  if exists(select 1 from public.custom_restaurant_order_state) or
     exists(select 1 from public.custom_restaurant_food_tickets) or
     exists(select 1 from public.print_jobs) or
     exists(select 1 from public.stock_movements) or
     exists(select 1 from public.payments) then
    raise exception 'INSTALL_EXECUTED_BUSINESS_TRANSACTION';
  end if;
end $check$;
select 'RESTAURANT_ATOMIC_INSTALL_DORMANT_SYNTHETIC_PASS';
SQL
echo 'Synthetic atomic package only; production-shaped migration/physical UAT still required.'
