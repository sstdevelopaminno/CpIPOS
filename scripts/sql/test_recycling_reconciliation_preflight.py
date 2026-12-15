#!/usr/bin/env python3
"""Run the actual Recycling diagnostic against literal fixtures in disposable PostgreSQL.

Usage: python3 scripts/sql/test_recycling_reconciliation_preflight.py
Requires psql and a disposable PostgreSQL connection configured via libpq.
No table creation, fixture inserts, credentials in command arguments, or live data reads.
"""
import csv
import io
import os
from pathlib import Path
import subprocess

if os.environ.get("CPIPOS_DISPOSABLE_SQL_TEST") != "1":
    raise SystemExit("Set CPIPOS_DISPOSABLE_SQL_TEST=1 only for disposable PostgreSQL.")

source = Path(__file__).with_name("recycling-reconciliation-preflight.sql").read_text()
select = source.split("WITH recent AS (", 1)[1].split("\nROLLBACK;", 1)[0]
fixtures = """WITH tx(id,tenant_id,branch_id,status,direction,total_minor,base_minor,vat_minor,tax_state,tax_snapshot,finance_document_id,created_at) AS (VALUES
 ('a','t','b','posted','sell',107,100,7,'vat_recorded','{}'::jsonb,'d1',now()-interval '1 day'),
 ('b','t','b','posted','buy',100,NULL,NULL,NULL,NULL,NULL,now()-interval '1 day'),
 ('c','t','b','posted','sell',100,100,7,'no_vat','{}'::jsonb,'d2',now()-interval '1 day'),
 ('d','t','b','voided','sell',107,100,7,'vat_recorded','{}'::jsonb,NULL,now()-interval '1 day'),
 ('e','t','b','posted','sell',100,100,0,'no_vat','{}'::jsonb,NULL,now()-interval '31 days'),
 ('f','t','b','posted','sell',100,100,NULL,'no_vat','{}'::jsonb,NULL,now()-interval '1 day')
), ent(tenant_id,branch_id,transaction_id,debit_minor,credit_minor) AS (VALUES
 ('t','b','a',107,0),('t','b','a',0,107),('other','b','a',99,0),
 ('t','b','c',100,0),('t','b','c',0,90),('t','other','b',100,100),
 ('t','b','f',100,0),('t','b','f',0,100)
), doc(id,tenant_id,branch_id) AS (VALUES ('d1','t','b'),('d2','other','b')), recent AS ("""
for table, fixture in (
    ("public.recycling_transactions", "tx"),
    ("public.recycling_accounting_entries", "ent"),
    ("public.finance_accounting_documents", "doc"),
):
    select = select.replace(table, fixture)
if "public." in select.lower():
    raise SystemExit("Unsubstituted public schema reference; review fixture before execution.")
query = fixtures + select
expected = {
    "transactions_checked": "5",
    "posted_checked": "4",
    "posted_sales_checked": "3",
    "posted_purchases_checked": "1",
    "legacy_tax_snapshot_review": "1",
    "tax_shape_review": "2",
    "missing_local_entries_review": "1",
    "local_entry_balance_review": "1",
    "finance_scope_review": "1",
    "posted_finance_links": "1",
    "recycling_evidence": "REVIEW_COUNTS_AND_RUN_UAT",
    "finance_link_evidence": "REVIEW_LINKS_AND_RUN_UAT",
}
result = subprocess.run(
    ["psql", "-X", "--csv", "-q", "-v", "ON_ERROR_STOP=1"],
    input="BEGIN READ ONLY;\nSET LOCAL statement_timeout='10s';\n" + query + "\nROLLBACK;\n",
    capture_output=True, text=True, check=True,
)
rows = list(csv.DictReader(io.StringIO(result.stdout)))
if rows != [expected]:
    raise SystemExit(f"Recycling fixture mismatch: {rows!r}")
print("PASS: all Recycling aggregate fixture checks.")
