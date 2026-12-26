#!/usr/bin/env python3
"""Restore a production-catalog-derived *subset*, never business rows or live DDL.
Use only the two marked local PostgreSQL 17 databases in the dedicated CI job.
Excluded dependencies, RLS policy bodies and noncanonical triggers make this
an install/rollback rehearsal, not a complete production schema or sales UAT.
"""
import argparse
import json
import os
import re
import subprocess
from pathlib import Path

ROOT = Path(__file__).resolve().parents[1]
SNAPSHOT = ROOT / "docs/ops/rw-mobile-schema-projection-20261217.json"
CATALOG = ROOT / "docs/sql/release/rw-mobile-schema-projection-catalog.sql"
SOURCE = "rw_mobile_schema_source"
CLONE = "rw_production_rehearsal"
ROLES = ("anon", "authenticated", "service_role")
PRIVILEGES = ("SELECT", "INSERT", "UPDATE", "DELETE", "TRUNCATE", "REFERENCES", "TRIGGER")
CANONICAL = {
    ("app", "sync_orders_financial_pair"),
    ("app", "enforce_non_delivery_catalog_unit_price"),
    ("app", "create_pos_order_tx"),
    ("app", "complete_pos_payment_tx"),
    ("public", "create_pos_order_tx"),
    ("public", "complete_pos_payment_tx"),
}

def ident(value):
    if not re.fullmatch(r"[a-z_][a-z0-9_]*", value):
        raise ValueError("unexpected identifier")
    return '"' + value + '"'

def fragment(value):
    # Snapshot only contains catalog-generated expression/constraint/index DDL.
    # Reject statement delimiters, comments and psql meta commands.
    if not isinstance(value, str) or any(x in value for x in (";", "--", "/*", "*/", "\n", "\r", "\\")):
        raise ValueError("unexpected catalog SQL fragment")
    return value

def target(name):
    return "public." + ident(name)

def role_priv(role, priv):
    if role not in ROLES or priv not in PRIVILEGES:
        raise ValueError("unexpected ACL")
    return ident(role), priv

def sql_string(value):
    fragment(value)
    return "'" + value.replace("'", "''") + "'"

def load():
    s = json.loads(SNAPSHOT.read_text())
    assert s["server_major"] == 17
    assert len(s["tables"]) == 24
    assert len(s["enums"]) == 8
    assert len(s["canonical_triggers"]) == 2
    assert len(s["unique_indexes"]) == 11
    assert sum(len(t["columns"]) for t in s["tables"]) == 357
    assert sum(len(t["constraints"]) for t in s["tables"]) == 140
    assert sum(c["outside_scope"] for t in s["tables"] for c in t["constraints"]) == 8
    return s

def canonical_definitions():
    source = (ROOT / "docs/sql/tests/rw-canonical-rpc-fixture.sql").read_text()
    functions = re.findall(r"(?ms)^CREATE OR REPLACE FUNCTION (app|public)\.([a-z_]+)\(.*?^\$function\$;", source)
    statements = re.findall(r"(?ms)^CREATE OR REPLACE FUNCTION (?:app|public)\.[a-z_]+\(.*?^\$function\$;", source)
    assert set(functions) == CANONICAL and len(statements) == 6
    return statements

def build_sql(s):
    statements = [
        "CREATE ROLE anon NOLOGIN;",
        "CREATE ROLE authenticated NOLOGIN;",
        "CREATE ROLE service_role NOLOGIN BYPASSRLS;",
        "CREATE SCHEMA app;",
        "CREATE SCHEMA extensions;",
        "SET search_path=public,pg_catalog;",
    ]
    enums = {e["name"] for e in s["enums"]}
    for e in s["enums"]:
        assert e["schema"] == "public"
        statements.append("CREATE TYPE " + target(e["name"]) + " AS ENUM (" + ",".join(sql_string(x) for x in e["labels"]) + ");")
    for t in s["tables"]:
        cols = []
        for c in t["columns"]:
            ty = c["type"]
            assert ty in enums or re.fullmatch(r"(uuid|text|boolean|timestamp with time zone|jsonb|integer|bigint|date|numeric\(\d+,\d+\))", ty)
            assert c["identity"] == c["generated"] == ""
            value = ident(c["name"]) + " " + ty
            if c["default"] is not None:
                default = fragment(c["default"])
                # All observed defaults are constant values or these built-ins.
                assert re.fullmatch(r"(now\(\)|gen_random_uuid\(\)|true|false|\d+|'[^']*'::[a-z_]+)", default)
                value += " DEFAULT " + default
            if c["not_null"]:
                value += " NOT NULL"
            cols.append(value)
        statements.append("CREATE TABLE " + target(t["name"]) + " (" + ",".join(cols) + ");")
    # Keys and checks before indexes and inter-table FKs.
    for t in s["tables"]:
        for c in t["constraints"]:
            if c["kind"] != "f":
                assert c["kind"] in ("p", "u", "c") and c["validated"]
                assert c["definition"].startswith(("PRIMARY KEY", "UNIQUE", "CHECK"))
                statements.append("ALTER TABLE " + target(t["name"]) + " ADD CONSTRAINT " + ident(c["name"]) + " " + fragment(c["definition"]) + ";")
    for table, name, definition in s["unique_indexes"]:
        assert definition.startswith("CREATE UNIQUE INDEX " + name + " ON public." + table + " ")
        statements.append(fragment(definition) + ";")
    for t in s["tables"]:
        for c in t["constraints"]:
            if c["kind"] == "f" and not c["outside_scope"]:
                assert c["definition"].startswith("FOREIGN KEY") and c["validated"]
                statements.append("ALTER TABLE " + target(t["name"]) + " ADD CONSTRAINT " + ident(c["name"]) + " " + fragment(c["definition"]) + ";")
        name = target(t["name"])
        if t["rls"]:
            statements.append("ALTER TABLE " + name + " ENABLE ROW LEVEL SECURITY;")
        if t["force_rls"]:
            statements.append("ALTER TABLE " + name + " FORCE ROW LEVEL SECURITY;")
        statements.append("REVOKE ALL ON " + name + " FROM PUBLIC,anon,authenticated,service_role;")
        for role, priv in t["table_grants"]:
            role, priv = role_priv(role, priv)
            statements.append("GRANT " + priv + " ON " + name + " TO " + role + ";")
        for role, priv, col in t["column_grants"]:
            role, priv = role_priv(role, priv)
            assert priv in ("SELECT", "INSERT", "UPDATE", "REFERENCES")
            statements.append("GRANT " + priv + " (" + ident(col) + ") ON " + name + " TO " + role + ";")
    # pg_dump likewise disables body checks while restoring existing functions;
    # A1 and A2 are later installed with checks ENABLED.
    statements += ["SET check_function_bodies=false;", *canonical_definitions(), "RESET check_function_bodies;"]
    for table, name, definition, enabled in s["canonical_triggers"]:
        assert enabled == "O" and definition.startswith("CREATE TRIGGER " + name + " ")
        assert " ON public." + table + " " in definition
        assert definition.endswith(("app.enforce_non_delivery_catalog_unit_price()", "app.sync_orders_financial_pair()"))
        statements.append(fragment(definition) + ";")
    return "\n".join(statements) + "\n"

def psql(db, *args, input=None):
    assert db in (SOURCE, CLONE)
    return subprocess.run(["psql", "-X", "-w", "-h", "127.0.0.1", "-p", "5432", "-U", "postgres", "-d", db,
                           "-v", "ON_ERROR_STOP=1", *args], input=input, text=True,
                          check=True, stdout=subprocess.PIPE).stdout

def restored_constraint(c):
    # PostgreSQL reparses a nested AND condition into one flattened AND.
    # Allow ONLY the three catalog expressions observed in this snapshot;
    # preserve the operands and every other field exactly.
    flatten = {
        "rw_ap_payment_proposals_evidence_ref_check": ("evidence_ref", 8, 120),
        "rw_supplier_invoices_evidence_ref_check": ("evidence_ref", 8, 120),
        "rw_supplier_invoices_invoice_no_check": ("invoice_no", 1, 90),
    }
    if c["name"] not in flatten:
        return c
    col, low, high = flatten[c["name"]]
    left = f"(length({col}) >= {low})"
    right = f"(length({col}) <= {high})"
    last = f"({col} = btrim({col}))"
    nested = f"CHECK ((({left} AND {right}) AND {last}))"
    flat = f"CHECK (({left} AND {right} AND {last}))"
    assert c["definition"] == nested, c["name"]
    return {**c, "definition": flat}


def compare(s, db):
    observed = json.loads(psql(db, "-At", "-f", str(CATALOG)))
    assert observed["server_major"] == s["server_major"]
    assert observed["enums"] == s["enums"]
    actual = {t["name"]: t for t in observed["tables"]}
    assert set(actual) == {t["name"] for t in s["tables"]}
    for t in s["tables"]:
        a = actual[t["name"]]
        for key in ("columns", "rls", "force_rls", "table_grants", "column_grants"):
            if a[key] != t[key]:
                raise RuntimeError(f"{db}: {t['name']} {key} differs")
        # Constraint names are unique per table; collation-specific catalog row
        # ordering is not a structural difference. Compare each definition exactly.
        expected_constraints = {c["name"]: restored_constraint(c) for c in t["constraints"] if not c["outside_scope"]}
        actual_constraints = {c["name"]: c for c in a["constraints"]}
        if actual_constraints != expected_constraints:
            for name in sorted(set(actual_constraints) | set(expected_constraints)):
                if actual_constraints.get(name) != expected_constraints.get(name):
                    print(f"Constraint mismatch {t['name']}.{name}: expected={expected_constraints.get(name)!r}; actual={actual_constraints.get(name)!r}", flush=True)
            raise RuntimeError(f"{db}: {t['name']} in-scope constraints differ")
        assert a["policies"] == 0
        assert a["triggers"] == sum(1 for item in s["canonical_triggers"] if item[0] == t["name"])
        assert psql(db, "-Atc", "select count(*) from " + target(t["name"])).strip() == "0"
    extra_sql = """
with scope as (select c.oid,c.relname from pg_class c join pg_namespace n on n.oid=c.relnamespace
 where n.nspname='public' and c.relname in (""" + ",".join(sql_string(t["name"]) for t in s["tables"]) + """))
select jsonb_build_object('unique_indexes',(select jsonb_agg(jsonb_build_array(s.relname,i.relname,pg_get_indexdef(i.oid)) order by s.relname,i.relname)
 from pg_index x join pg_class i on i.oid=x.indexrelid join scope s on s.oid=x.indrelid
 where not exists(select 1 from pg_constraint k where k.conindid=i.oid and k.conrelid=s.oid) and x.indisunique),
 'canonical_triggers',(select coalesce(jsonb_agg(jsonb_build_array(s.relname,t.tgname,pg_get_triggerdef(t.oid),t.tgenabled) order by s.relname,t.tgname),'[]'::jsonb)
 from pg_trigger t join scope s on s.oid=t.tgrelid join pg_proc p on p.oid=t.tgfoid join pg_namespace n on n.oid=p.pronamespace
 where not t.tgisinternal and n.nspname='app' and p.proname in ('enforce_non_delivery_catalog_unit_price','sync_orders_financial_pair')));
"""
    extras = json.loads(psql(db, "-Atc", extra_sql))
    for key in ("unique_indexes", "canonical_triggers"):
        if extras[key] != s[key]:
            raise RuntimeError(f"{db}: {key} differs")
    print(f"{db}: 24 relations / 357 columns / 132 in-scope constraints / 8 enum types / role ACL / 0 business rows PASS", flush=True)

def main():
    ap = argparse.ArgumentParser()
    ap.add_argument("--validate-only", action="store_true")
    args = ap.parse_args()
    snapshot = load()
    ddl = build_sql(snapshot)
    if args.validate_only:
        print("Scoped catalog snapshot and 6 tracked canonical definitions validated; no database connection")
        return
    assert os.environ.get("PGHOST") == "127.0.0.1" and os.environ.get("PGPORT") == "5432"
    assert os.environ.get("PGDATABASE") == SOURCE
    assert not any(os.environ.get(k) for k in ("PGHOSTADDR", "PGSERVICE", "PGSERVICEFILE", "PGOPTIONS", "DATABASE_URL", "SUPABASE_ACCESS_TOKEN", "SUPABASE_DB_PASSWORD"))
    assert psql(SOURCE, "-Atc", "select current_setting('server_version_num')::int/10000").strip() == "17"
    assert psql(SOURCE, "-Atc", "select count(*) from pg_tables where schemaname='public'").strip() == "0"
    psql(SOURCE, "-1", input=ddl)
    compare(snapshot, SOURCE)
    psql(SOURCE, "-c", "create database " + CLONE)
    container = os.environ["RW_SCHEMA_POSTGRES_CONTAINER"]
    assert re.fullmatch(r"[0-9a-f]{12,64}", container)
    # Use the service's own PG17 client to avoid client/server version drift.
    dump = subprocess.run(["docker", "exec", container, "pg_dump", "-w", "-U", "postgres", "-d", SOURCE, "--schema-only"],
                          check=True, text=True, stdout=subprocess.PIPE).stdout
    # Dump stays only in memory on the disposable runner. Never an artifact.
    subprocess.run(["docker", "exec", "-i", container, "psql", "-X", "-w", "-U", "postgres", "-d", CLONE,
                    "-v", "ON_ERROR_STOP=1", "-1"], input=dump, text=True, check=True, stdout=subprocess.DEVNULL)
    compare(snapshot, CLONE)
    psql(CLONE, "-c", "comment on database " + CLONE + " is 'CPI_RW_DISPOSABLE_SCHEMA_ONLY'")
    subprocess.run(["bash", "scripts/rehearse-rw-canonical-dormant-local.sh"], cwd=ROOT, check=True,
                   env={**os.environ, "PGUSER": "postgres", "RW_LOCAL_PGPORT": "5432"})
    compare(snapshot, CLONE)
    print("A1/A2 SCOPED LIVE-CATALOG SCHEMA-ONLY RESTORE AND ROLLBACK PASS; FULL SCHEMA/POLICIES/EXTERNAL FKS NOT REHEARSED")
    print("RELEASE BLOCKED: 8 external FKs, 46 other triggers, 43 policies, nonunique indexes and out-of-scope schema were not restored.")

if __name__ == "__main__":
    main()
