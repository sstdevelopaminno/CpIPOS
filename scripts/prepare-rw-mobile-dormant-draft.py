#!/usr/bin/env python3
"""Render the mobile-only A6 review payload from the already tested SQL.
No CLI link, database connection, migration registration or production execution.
"""
import argparse
import re
from pathlib import Path

ROOT = Path(__file__).resolve().parents[1]
SQL = ROOT / "docs/sql"
OUT = SQL / "release/rw-mobile-counter-dormant-draft.sql"

PREFLIGHT = """-- A6 MOBILE COUNTER DORMANT REVIEW DRAFT. NOT an authorized migration.
-- Reuses registered A1-A5 and existing Primary order/payment transactions.
-- No enrollment, EXECUTE grants, shared trigger attachment or live data changes.
-- Run only after the exact prior migrations, in one reviewed transaction.
set local lock_timeout='3s';
set local statement_timeout='30s';
do $preflight$
declare obj regclass; fn regprocedure; n text; r text; cnt bigint;
begin
 if to_regclass('public.rw_checkout_release') is null
 or to_regclass('public.rw_fiscal_issuance_candidate_v1') is null
 or to_regclass('public.rw_ap_gl_links') is null then raise exception 'RW_MOBILE_DORMANT_DEPENDENCIES';end if;
 if exists(select 1 from public.rw_checkout_release)
 or not exists(select 1 from pg_constraint where conrelid='public.rw_checkout_release'::regclass and conname='rw_checkout_install_empty_fence' and convalidated and pg_get_expr(conbin,conrelid)='false')
 then raise exception 'RW_MOBILE_REQUIRES_DORMANT_RELEASE';end if;
 foreach n in array array['public.rw_cash_intents_v1','public.rw_cash_cancel_audit_v1','public.rw_cash_resolution_audit_v1','public.rw_cash_reversal_review_v1'] loop
  obj:=to_regclass(n);
  if obj is null or not exists(select 1 from pg_constraint where conrelid=obj and conname='rw_recovery_install_empty_fence' and convalidated and pg_get_expr(conbin,conrelid)='false') then raise exception 'RW_MOBILE_RECOVERY_NOT_DORMANT:%',n;end if;
  execute format('select count(*) from %s',obj) into cnt;
  if cnt<>0 then raise exception 'RW_MOBILE_RECOVERY_NOT_EMPTY:%',n;end if;
 end loop;
 foreach n in array array['public.rw_checkout_cash_v1(uuid,uuid,uuid,uuid,uuid,jsonb,bigint,bigint,text,uuid,text)','app.rw_cash_current_scope_v1(uuid,uuid,uuid,uuid)'] loop
  fn:=to_regprocedure(n);
  if fn is null or exists(select 1 from pg_proc where oid=fn and prosecdef) then raise exception 'RW_MOBILE_DORMANT_FUNCTION:%',n;end if;
  foreach r in array array['anon','authenticated','service_role'] loop
   if has_function_privilege(r,fn,'EXECUTE') then raise exception 'RW_MOBILE_DORMANT_EXECUTE:%:%',n,r;end if;
  end loop;
 end loop;
 if to_regclass('app.rw_mobile_shared_release_v1') is not null or to_regclass('app.rw_mobile_close_receipts_v1') is not null
 or to_regprocedure('app.rw_exclusive_insert_fence_v1()') is not null or to_regprocedure('app.rw_exclusive_mutation_fence_v1()') is not null
 or to_regprocedure('app.rw_registered_quote_fence_v1()') is not null
 or to_regprocedure('public.rw_mobile_atomic_close_v1(uuid,uuid,uuid,uuid,bigint)') is not null
 or to_regprocedure('public.rw_mobile_close_receipt_v1(uuid,uuid,uuid,uuid,uuid)') is not null
 then raise exception 'RW_MOBILE_DORMANT_NAME_COLLISION';end if;
 if exists(select 1 from pg_trigger where not tgisinternal and tgname in ('rw_exclusive_order_insert_v1','rw_exclusive_payment_insert_v1','rw_exclusive_item_insert_v1','rw_registered_quote_insert_v1','rw_exclusive_order_mutation_v1','rw_exclusive_payment_mutation_v1','rw_exclusive_item_mutation_v1'))
 then raise exception 'RW_MOBILE_SHARED_TRIGGER_ALREADY_ATTACHED';end if;
end $preflight$;

"""
NAMES = {
    "rw_mobile_shared_release_rehearsal": "rw_mobile_shared_release_v1",
    "rw_mobile_legacy_shift_block_rehearsal": "rw_mobile_legacy_shift_block_v1",
    "rw_mobile_checkout_actor_rehearsal": "rw_mobile_checkout_actor_v1",
    "rw_mobile_shift_reconcile_rehearsal": "rw_mobile_shift_reconcile_v1",
    "rw_mobile_close_receipt_rehearsal": "rw_mobile_close_receipts_v1",
    "rw_mobile_atomic_close_rehearsal": "rw_mobile_atomic_close_impl_v1",
}

def after(text, anchor):
    assert text.count(anchor) == 1, anchor
    return text.split(anchor, 1)[1]

def before(text, anchor):
    assert text.count(anchor) == 1, anchor
    return text.split(anchor, 1)[0]

def render():
    checkout = after((SQL / "rw-mobile-canonical-checkout-rehearsal.sql").read_text(), "end $guard$;\n")
    finance = after((SQL / "rw-mobile-financial-reconciliation-rehearsal.sql").read_text(), "\\ir rw-cash-intent-reconciliation-fence-rehearsal.sql\n")
    close = after((SQL / "rw-mobile-atomic-close-rehearsal.sql").read_text(), "end $guard$;\n")
    # The A5 migration already installs recovery functions and four hard-fenced
    # tables. Do not replay the rehearsal's CREATE TABLE or trigger statements.
    shared = before(finance, "\n-- A missing shift or parent")
    finance = after(finance, shared)
    # Require explicit shared enrollment on the staff checkout path as well as
    # on recovery. The new enrollment table cannot contain rows at install.
    original = "if s.metadata->>'source' is distinct from 'mobile_counter_pilot'"
    assert checkout.count(original) == 1
    checkout = checkout.replace(original, "if not exists(select 1 from app.rw_mobile_shared_release_rehearsal r where r.tenant_id=t and r.branch_id=b)\n or s.metadata->>'source' is distinct from 'mobile_counter_pilot'")
    # Copy only the quote-fence function, not its shared trigger attachment.
    reg = (SQL / "rw-cash-intent-reconciliation-fence-rehearsal.sql").read_text()
    start = "create function app.rw_registered_quote_fence_v1()"
    quote = start + before(after(reg, start), "create trigger rw_registered_quote_insert_v1")
    body = shared + "\n" + checkout + "\n" + finance + "\n" + quote + "\n" + close
    body = body.replace("Patch the actual dormant writer only in the disposable rollback savepoint.", "Patch only the prior hard-fenced dormant writer; no role is granted EXECUTE.")
    body = body.replace("explicitly in this rehearsal.", "explicitly enrolled in the future reviewed activation.")
    for old, new in NAMES.items():
        body = body.replace(old, new)
    # The rehearsal replaced already-revoked trigger functions. A5 does not
    # create them, so A6 explicitly revokes the default PUBLIC EXECUTE.
    body += """
-- Hard installation fences: even a privileged INSERT cannot enroll or close.
alter table app.rw_mobile_shared_release_v1 add constraint rw_mobile_install_empty_fence check(false);
alter table app.rw_mobile_close_receipts_v1 add constraint rw_mobile_install_empty_fence check(false);
revoke all on function app.rw_exclusive_insert_fence_v1(), app.rw_exclusive_mutation_fence_v1(), app.rw_registered_quote_fence_v1() from public,anon,authenticated,service_role;
"""
    result = PREFLIGHT + body
    # Exact production draft must not contain psql includes, grants, fixture
    # identity checks, shared trigger attachments, or activation instructions.
    assert not re.search(r"(?im)^\s*(?:\\|grant\b|create\s+trigger\b|drop\s+constraint\b|alter\s+table\s+public\.rw_checkout_release\b)", result)
    assert "rw_warehouse_test" not in result and "rw_cash_auth_test" not in result
    assert result.count("add constraint rw_mobile_install_empty_fence check(false)") == 2
    return result

if __name__ == "__main__":
    p = argparse.ArgumentParser()
    p.add_argument("--check", action="store_true")
    args = p.parse_args()
    result = render()
    if args.check:
        assert OUT.read_text() == result, "A6 review payload differs from tracked generator"
        print("RW A6 exact dormant payload verification PASS")
    else:
        OUT.write_text(result)
        print(f"Prepared {OUT.relative_to(ROOT)} (review draft, not a migration)")
