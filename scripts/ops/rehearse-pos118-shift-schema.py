#!/usr/bin/env python3
"""Schema-only rehearsal for the installed POS118 P2 baseline and additive expense edit. Never applies to Primary."""
import argparse
from contextlib import contextmanager
import datetime as dt
import hashlib
import types
import os
from pathlib import Path
import re
import secrets
import subprocess
import sys
import json
import tempfile
import time

ROOT = Path(__file__).resolve().parents[2]
IMAGE = "supabase/postgres:17.6.1.121@sha256:69e57a409628a809e3778a4d176eb97e32d7c961131ac025b77ad094c0b2d49e"
MID_COMMIT = "e5797a85533f27fb5d0eebb5c68128a99f1c4357"
MID_PATH = "supabase/migrations/20261225035630_pos118_midnight_shift_worker_v1.sql"
MID_HASH = "aacda18e8bd65d927db1c551c7c05dc0fb66cbf14fc5b71ecbcfdf070d4dae7a"
EXP_COMMIT = "915fcc9186a0d15e97a33869be6998cb30dcc371"
EXP_PATH = "docs/sql/drafts/20261225_pos118_shift_expenses_receipt_mode.sql"
EXP_HASH = "522173d7d0d9d5d210dea50c2666e112d3a0f3a0040611a940b004a79482751b"
RB_PATH = "docs/sql/drafts/pos118_shift_features_pre_activation_rollback.sql"
RB_HASH = "08733a9d175c752d65b83ef5375560518a3d7463644d342723f688bc66b54722"
P2_PATH = "docs/sql/drafts/pos118_receipt_tender_reconcile_20261227.sql"
P2_HASH = "c7f127129136cbe3f968e4ff13f6117375ff42b0c43449bf1bdcff9dd0313b3c"
EDIT_COMMIT = "3911a4bacdaf97942ebdc154be2498754b9c03eb"
EDIT_PATH = "docs/sql/drafts/pos118_expense_edit_20261227.sql"
EDIT_HASH = "621def6c9dc7cee90fffbef5a390b4c029407624407ad2cde28dd2c1078df306"
EDIT_NAME = b"public.pos118_shift_expense_edit_v1"
EDIT_SIGNATURE = EDIT_NAME+b"(uuid,uuid,uuid,uuid,text,numeric,numeric,text)"
EDIT_BASELINE = (
    (b"public.pos118_shift_expenses_v1", b"public.pos118_shift_expenses_v1(uuid,uuid,text,uuid,text,numeric,numeric,text)"),
    (b"app.pos118_feature_session_v1", b"app.pos118_feature_session_v1(uuid)"),
    (b"app.pos118_expense_mutation_guard_v1", b"app.pos118_expense_mutation_guard_v1()"),
    (b"app.pos118_expense_close_snapshot_v1", b"app.pos118_expense_close_snapshot_v1()"),
)

CORRECTION_TARGETS = (
    (b"public.pos118_edit_sales_record_tx_v1", b"public.pos118_edit_sales_record_tx_v1(uuid,uuid,uuid,uuid,text,text,text)"),
    (b"app.pos118_record_paid_receipt_decision_v1", b"app.pos118_record_paid_receipt_decision_v1()"),
)
HELPER_PATH = "scripts/qa/pos118-private-schema-bundle.py"
HELPER_HASH = "06a64f2ddf2159622b6006be2bc0629810f38f81f45e4e469b87047d9300b50d"
WIN_EXPORT_PATH = "scripts/ops/prepare-pos118-private-schema-export-windows.py"
WIN_EXPORT_HASH = "91eb71c7b258905008212f17720fe2c9a9683eb6744f6cb36bc2bd22ef4208e9"
DB = "postgres"  # pg_cron requires its configured database; only in disconnected Docker
# Only the protected runner's private in-process handoff uses these bounds.
# The secret-shard transport and its 1.28 MB limit remain unchanged.
CLOUD_LOCAL_ARCHIVE_MAX = 11 * 1024 * 1024
CLOUD_LOCAL_BUNDLE_MAX = 16 * 1024 * 1024

class RehearsalError(RuntimeError):
    pass

class RestoreProcessError(RehearsalError):
    # Fixed diagnostic fields only, never retain raw stderr/SQL in exceptions.
    def __init__(self, code, category, kind="UNKNOWN", sqlstate="UNAVAILABLE", line=0):
        super().__init__(code)
        self.category=category
        self.kind=kind
        self.sqlstate=sqlstate
        self.line=line

def require(condition, code):
    if not condition:
        raise RehearsalError(code)

def sha(data):
    return hashlib.sha256(data).hexdigest()

def checked(data, expected, code):
    require(sha(data) == expected, code)
    return data

def checked_python_source(path, expected, code):
    # Windows Git may check out CRLF. Canonicalize only CRLF to the pinned LF
    # bytes, and still reject any content change or lone carriage return.
    data=path.read_bytes().replace(b"\r\n",b"\n")
    return checked(data,expected,code)

def load_pinned_python(path, expected, code, name):
    data=checked_python_source(path,expected,code)
    module=types.ModuleType(name)
    module.__file__=str(path)
    sys.dont_write_bytecode=True
    exec(compile(data,str(path),"exec"),module.__dict__)
    return module

def body(sql):
    # Exact pinned SQL only; strip top-level single transaction boundary.
    lines = sql.splitlines(keepends=True)
    begins = [i for i, line in enumerate(lines) if line.strip().upper() == b"BEGIN;"]
    ends = [i for i, line in enumerate(lines) if line.strip().upper() == b"COMMIT;"]
    require(len(begins) == len(ends) == 1 and begins[0] < ends[0], "TRANSACTION_BOUNDARY_INVALID")
    require(not any(line.strip() and not line.lstrip().startswith(b"--") for line in lines[:begins[0]] + lines[ends[0]+1:]), "OUTSIDE_TRANSACTION")
    return b"".join(lines[begins[0]+1:ends[0]])

# Use existing Docker/Git binaries under local OS environment; no PG/Supabase
# credentials, GitHub secrets or remote Docker environment are forwarded.
ENV_KEYS = {"PATH","SYSTEMROOT","WINDIR","SYSTEMDRIVE","USERPROFILE","HOME",
            "APPDATA","LOCALAPPDATA","TEMP","TMP","TMPDIR","COMSPEC","PATHEXT"}
def local_env():
    return {k:v for k,v in os.environ.items() if k.upper() in ENV_KEYS}

# Fixed categories only: pg_restore/psql stderr can contain private schema names.
LOCAL_DIAGNOSTIC_STAGES = {
    "P2_ATOMIC_ROLLBACK_FAILED", "P2_CORRECTION_INSTALL_FAILED", "P2_LOCAL_BASELINE_RESTORE_FAILED", "P2_CORRECTION_REINSTALL_FAILED",
    "EDIT_ATOMIC_ROLLBACK_FAILED", "EDIT_INSTALL_FAILED", "EDIT_REMOVE_LOCAL_FAILED", "EDIT_REINSTALL_FAILED",
    "LOCAL_ROLE_RESTORE_FAILED", "LOCAL_ROLE_BOOTSTRAP_FAILED",
    "FULL_SCHEMA_RESTORE_FAILED", "SYNTHETIC_FULL_SCHEMA_RESTORE_FAILED", "LOCAL_RESTORE_DIAGNOSTIC_SQL_FAILED", "CREATE_LOCAL_DB_FAILED", "LOCAL_DB_RESET_FAILED",
    "COMBINED_ATOMIC_ROLLBACK_FAILED", "MIDNIGHT_WRITER_FENCE_INSTALL_FAILED",
    "EXPENSE_RECEIPT_INSTALL_FAILED", "PRE_ACTIVATION_ROLLBACK_FAILED",
    "EXPENSE_RECEIPT_REINSTALL_FAILED", "SYNTHETIC_EXTENSION_SETUP_FAILED",
}
RESTORE_FAILURE_STAGES = {"FULL_SCHEMA_RESTORE_FAILED","SYNTHETIC_FULL_SCHEMA_RESTORE_FAILED",
                          "LOCAL_RESTORE_DIAGNOSTIC_SQL_FAILED"}
# Longest-first, fixed vocabulary. A private TOC name is never printed.
RESTORE_OBJECT_KINDS = tuple(sorted((
    "MATERIALIZED VIEW DATA","MATERIALIZED VIEW","FOREIGN TABLE","FOREIGN DATA WRAPPER",
    "FOREIGN SERVER","USER MAPPING","TABLE ATTACH","INDEX ATTACH","FK CONSTRAINT",
    "CHECK CONSTRAINT","DEFAULT ACL","EVENT TRIGGER","SEQUENCE OWNED BY","SEQUENCE SET",
    "TABLE DATA","ROW SECURITY","SECURITY LABEL","SHELL TYPE","OPERATOR CLASS",
    "OPERATOR FAMILY","TEXT SEARCH CONFIGURATION","TEXT SEARCH DICTIONARY",
    "TEXT SEARCH PARSER","TEXT SEARCH TEMPLATE","PUBLICATION TABLE","PUBLICATION",
    "SUBSCRIPTION","DATABASE PROPERTIES","DATABASE","SCHEMA","EXTENSION",
    "FUNCTION","PROCEDURE","AGGREGATE","TYPE","DOMAIN","TABLE","VIEW","INDEX",
    "CONSTRAINT","TRIGGER","POLICY","DEFAULT","SEQUENCE","ACL","COMMENT","RULE",
    "CAST","COLLATION","CONVERSION","LANGUAGE","OPERATOR","STATISTICS","SERVER",
    "TRANSFORM","ACCESS METHOD"
),key=len,reverse=True))

def postgres_error_lines(stderr):
    # pg_restore emits SQL with "Command was:", and --verbose emits object names.
    # Classify only actual error headers, never the following SQL or TOC names.
    return b"\n".join(line for line in stderr.splitlines() if re.match(
        rb"^(?:pg_restore: error:|psql:.*?: (?:ERROR|FATAL|PANIC):|(?:ERROR|FATAL|PANIC):)",line))

def local_failure_class(stderr):
    msg=(postgres_error_lines(stderr) or stderr).lower()
    for patterns, category in (
        ((b"superuser owned event trigger must execute a superuser owned function",), "EVENT_TRIGGER_OWNER_CONTEXT"),
        ((b"reserved role", b"role name is reserved", b"reserved for"), "RESERVED_ROLE"),
        ((b"grant options cannot be granted back to your own grantor",), "GRANTOR_CYCLE"),
        ((b"permission denied", b"must be superuser", b"not permitted", b"insufficient privilege", b"must have createrole", b"must be owner", b"must be member of role"), "INSUFFICIENT_PRIVILEGE"),
        ((b"can only create extension in database", b"cron.database_name"), "CRON_DATABASE_MISMATCH"),
        ((b"unrecognized configuration parameter", b"invalid value for parameter", b"cannot be changed"), "CONFIGURATION"),
        ((b"could not access file", b"could not load library", b"could not find function", b"undefined symbol"), "LIBRARY_OR_SYMBOL"),
        ((b"invalid locale",b"collation version mismatch",b"collation mismatch"),"COLLATION"),
        ((b"cannot be implemented", b"cannot create constraint", b"cannot create index", b"no partition of relation", b"partition bound", b"partition constraint"), "CONSTRAINT_OR_PARTITION"),
        ((b"cannot be altered",b"cannot change return type",b"cannot alter type",b"cannot drop",b"dependent objects"),"DEPENDENCY"),
        ((b"already exists",b"duplicate key",b"duplicate object"), "DUPLICATE_OBJECT"),
        ((b"does not exist",b"not found",b"no such file"), "MISSING_OBJECT"),
        ((b"extension", b"control file"), "EXTENSION"),
        ((b"syntax error",), "SQL_SYNTAX"),
        ((b"invalid input syntax",b"invalid byte sequence",b"out of range"),"INVALID_INPUT"),
        ((b"authentication failed", b"no password supplied", b"pg_hba.conf"), "LOCAL_AUTH"),
    ):
        if any(x in msg for x in patterns):
            return category
    return "OTHER"

def restore_object_kind(stderr):
    # PostgreSQL pg_restore prints the failing entry before the SQL error.
    # Match only a numeric TOC header + known object kind, not arbitrary text.
    for line in reversed(stderr.splitlines()):
        m=re.match(rb"^pg_restore: from TOC entry \d+;\s+\d+\s+\d+\s+(.+)$",line)
        if m:
            rest=m.group(1)
            for kind in RESTORE_OBJECT_KINDS:
                if rest.startswith(kind.encode()+b" ") or rest==kind.encode():
                    return kind.replace(" ","_")
            return "UNKNOWN"
    return "UNKNOWN"

def restore_sqlstate(stderr):
    # psql's VERBOSITY=verbose includes SQLSTATE in the error header. Extract
    # only a five-character code and a bounded numeric script line, never names.
    for line in stderr.splitlines():
        m=re.match(rb"^(?:psql:(?:<stdin>|stdin):(\d{1,8}): )?(?:ERROR|FATAL|PANIC):\s+([0-9A-Z]{5}):",line)
        if m:
            return m.group(2).decode("ascii"), int(m.group(1) or 0)
    return "UNAVAILABLE",0

def report_restore_failure(code,stderr):
    category=local_failure_class(stderr)
    kind=restore_object_kind(stderr)
    state,line=restore_sqlstate(stderr)
    print("POS118_LOCAL_RESTORE_OBJECT_KIND="+kind,flush=True)
    print("POS118_LOCAL_RESTORE_SQLSTATE="+state,flush=True)
    if line:
        print("POS118_LOCAL_RESTORE_SCRIPT_LINE="+str(line),flush=True)
    return RestoreProcessError(code,category,kind,state,line)

def run(args, code, data=None, timeout=120, cwd=ROOT):
    try:
        p = subprocess.run(args, input=data, stdout=subprocess.PIPE, stderr=subprocess.PIPE,
                           cwd=cwd, env=local_env(), timeout=timeout, check=False)
    except (OSError, subprocess.TimeoutExpired) as exc:
        if code in LOCAL_DIAGNOSTIC_STAGES:
            print("POS118_LOCAL_FAILURE_CLASS="+("TIMEOUT" if isinstance(exc,subprocess.TimeoutExpired) else "START_FAILED"),flush=True)
        raise RehearsalError(code) from None
    if p.returncode != 0 and code in LOCAL_DIAGNOSTIC_STAGES:
        print("POS118_LOCAL_FAILURE_CLASS="+local_failure_class(p.stderr),flush=True)
    if p.returncode != 0 and code == "SYNTHETIC_FULL_SCHEMA_RESTORE_FAILED":
        # This call site only receives an archive built from the fixed synthetic
        # image fixture in the no-secret job. Private archive restore retains
        # fixed-class-only diagnostics. Never log the SQL command or archive.
        for line in p.stderr.decode("utf-8",errors="replace").splitlines():
            if line.startswith(("pg_restore: error:","pg_restore: from TOC entry")):
                print("POS118_SYNTHETIC_RESTORE_DIAGNOSTIC="+line[:400],flush=True)
    if p.returncode != 0 and code in RESTORE_FAILURE_STAGES:
        raise report_restore_failure(code,p.stderr) from None
    require(p.returncode == 0, code)
    return p.stdout

def gitfile(commit, path, digest):
    cwd=ROOT
    if os.environ.get("GITHUB_ACTIONS")=="true":
        reference={MID_COMMIT:".pos118-reference-862",EXP_COMMIT:".pos118-reference-867",EDIT_COMMIT:".pos118-reference-expense-edit"}.get(commit)
        require(reference is not None,"UNKNOWN_REFERENCE")
        cwd=ROOT/reference
        require(run(["git","rev-parse","HEAD"],"REFERENCE_CHECKOUT_MISSING",cwd=cwd).decode().strip()==commit,"REFERENCE_CHECKOUT_MISMATCH")
    return checked(run(["git","show",commit+":"+path],"PINNED_SOURCE_UNAVAILABLE",cwd=cwd),digest,"PINNED_SOURCE_HASH_MISMATCH")


def correction_definition(data, name):
    # Definitions may only be extracted from the fixed reviewed target/dependency names.
    require(name in tuple(t[0] for t in CORRECTION_TARGETS+EDIT_BASELINE)+(EDIT_NAME,),"FUNCTION_NOT_ALLOWLISTED")
    pattern=(rb"^create (?:or replace )?function "+re.escape(name)+
             rb"\(.*?\bas[ \t\r\n]+(?P<tag>\$[A-Za-z_][A-Za-z0-9_]*\$|\$\$)(?P<src>.*?)"
             rb"(?P=tag);[ \t]*(?:\r?\n|$)")
    matches=list(re.finditer(pattern,data,re.I|re.M|re.S))
    require(len(matches)==1,"P2_EXACT_FUNCTION_DEFINITION_MISSING")
    definition=re.sub(rb"^create (?:or replace )?function",b"CREATE OR REPLACE FUNCTION",matches[0].group(0),count=1,flags=re.I)
    return definition,matches[0].group("src")

def correction_sources(m,e,p2):
    body(p2)
    previous=[correction_definition(source,t[0]) for source,t in zip((m,e),CORRECTION_TARGETS)]
    current=[correction_definition(p2,t[0]) for t in CORRECTION_TARGETS]
    require(all(a[1]!=b[1] for a,b in zip(previous,current)),"P2_EXPECTED_SOURCE_CHANGE_MISSING")
    return previous,current

def verify_correction_sources(sql,expected):
    for (_,signature),(_,source) in zip(CORRECTION_TARGETS,expected):
        # Hex avoids psql output escaping and preserves exact prosrc, including whitespace.
        observed=sql(b"SELECT encode(convert_to(prosrc,'UTF8'),'hex') FROM pg_proc WHERE oid=to_regprocedure('"+
                     signature+b"');\n","P2_EXACT_FUNCTION_PROBE_FAILED").strip()
        require(observed==source.hex().encode("ascii"),"P2_RESTORED_FUNCTION_SOURCE_MISMATCH")

def expense_edit_sources(expenses,edit):
    body(edit)
    baseline=[(signature,correction_definition(expenses,name)[1]) for name,signature in EDIT_BASELINE]
    return baseline,correction_definition(edit,EDIT_NAME)[1]

def verify_expense_edit_sources(sql,baseline):
    for signature,source in baseline:
        observed=sql(b"SELECT encode(convert_to(prosrc,'UTF8'),'hex') FROM pg_proc WHERE oid=to_regprocedure('"+
                     signature+b"');\n","EDIT_SOURCE_PROBE_FAILED").strip()
        require(observed==source.hex().encode("ascii"),"EDIT_RESTORED_SOURCE_MISMATCH")

def verify_expense_edit_installed(sql,source):
    verify_expense_edit_sources(sql,[(EDIT_SIGNATURE,source)])
    result=sql(b"""SELECT
        EXISTS(SELECT 1 FROM pg_proc WHERE oid=to_regprocedure('public.pos118_shift_expense_edit_v1(uuid,uuid,uuid,uuid,text,numeric,numeric,text)') AND NOT prosecdef) AND
        has_function_privilege('service_role','public.pos118_shift_expense_edit_v1(uuid,uuid,uuid,uuid,text,numeric,numeric,text)','execute') AND
        NOT has_function_privilege('anon','public.pos118_shift_expense_edit_v1(uuid,uuid,uuid,uuid,text,numeric,numeric,text)','execute') AND
        NOT has_function_privilege('authenticated','public.pos118_shift_expense_edit_v1(uuid,uuid,uuid,uuid,text,numeric,numeric,text)','execute');
    ""","EDIT_ACL_PROBE_FAILED").strip()
    require(result==b"t","EDIT_ACL_CHECK_FAILED")

def load_helper():
    path = ROOT / HELPER_PATH
    return load_pinned_python(path,HELPER_HASH,"BUNDLE_HELPER_HASH_MISMATCH","trusted_bundle_helper")

@contextmanager
def cloud_local_bundle_limit(helper):
    # The caller owns an isolated, freshly loaded pinned helper instance.
    # Adjust only its in-process size limit; restore even on failure.
    previous = helper.MAX
    require(previous == helper.CHUNK * helper.COUNT == 1_280_000, "LEGACY_BUNDLE_LIMIT_CHANGED")
    try:
        helper.MAX = CLOUD_LOCAL_BUNDLE_MAX
        yield
    finally:
        helper.MAX = previous

def pack_cloud_local_bundle(helper, archive, roles, version, now):
    require(isinstance(archive, bytes) and 0 < len(archive) <= CLOUD_LOCAL_ARCHIVE_MAX,
            "CLOUD_LOCAL_ARCHIVE_SIZE_REJECTED")
    with cloud_local_bundle_limit(helper):
        raw = helper.make_bundle(archive, roles, version, now)
        digest = sha(raw)
        checked_archive, checked_roles = helper.unpack(raw, digest, now)
        require(checked_archive == archive and checked_roles == sorted(roles),
                "CLOUD_LOCAL_BUNDLE_ROUNDTRIP_FAILED")
    return raw, digest

def require_protected_cloud_local():
    require(os.name == "posix" and os.environ.get("GITHUB_ACTIONS") == "true"
            and os.environ.get("GITHUB_REF") == "refs/heads/main"
            and os.environ.get("GITHUB_REPOSITORY") == "sstdevelopaminno/CpIPOS"
            and os.environ.get("GITHUB_EVENT_NAME") == "workflow_dispatch"
            and os.environ.get("CPI_SCHEMA_PREFLIGHT_ENABLED") == "true",
            "PROTECTED_CLOUD_LOCAL_REQUIRED")
    require(not any(os.environ.get(k) for k in ("CPI_SCHEMA_DATABASE_URL", "DATABASE_URL",
            "PGPASSWORD", "PGSERVICE", "SUPABASE_DB_PASSWORD", "SUPABASE_ACCESS_TOKEN",
            "CPI_POS118_ONE_SHOT_ROLE_ISSUER")),
            "CLOUD_LOCAL_CREDENTIAL_INPUT_REJECTED")
    require(not any(k.startswith("CPI_POS118_SCHEMA_EXPORT_") for k in os.environ),
            "CLOUD_LOCAL_SHARD_INPUT_REJECTED")

def read_cloud_local_bundle(helper, bundle, expected):
    require_protected_cloud_local()
    # Accept only the producer's named private TemporaryDirectory on this runner.
    require(bundle.is_absolute() and bundle.name == "bundle.json"
            and bundle.parent.name.startswith("cpi-pos118-cloud-")
            and bundle.parent.parent.resolve() == Path(tempfile.gettempdir()).resolve()
            and not bundle.is_symlink() and not bundle.parent.is_symlink()
            and bundle.is_file() and bundle.parent.is_dir(),
            "CLOUD_LOCAL_BUNDLE_PATH_REJECTED")
    require(bundle.stat().st_mode & 0o077 == 0 and bundle.parent.stat().st_mode & 0o077 == 0,
            "CLOUD_LOCAL_BUNDLE_PERMISSIONS_REJECTED")
    require(0 < bundle.stat().st_size <= CLOUD_LOCAL_BUNDLE_MAX, "CLOUD_LOCAL_BUNDLE_SIZE_REJECTED")
    with cloud_local_bundle_limit(helper):
        archive, roles = helper.unpack(bundle.read_bytes(), expected, dt.datetime.now(dt.timezone.utc))
    require(0 < len(archive) <= CLOUD_LOCAL_ARCHIVE_MAX, "CLOUD_LOCAL_ARCHIVE_SIZE_REJECTED")
    print("POS118_CLOUD_LOCAL_BUNDLE_VERIFIED", flush=True)
    return archive, roles

def cloud_local_bundle_selftest():
    from unittest.mock import patch
    helper = load_helper()
    now = dt.datetime.now(dt.timezone.utc)
    original = helper.MAX
    # Larger than the legacy secret transport, with synthetic bytes only.
    archive = b"PGDMP" + b"x" * (original + 1)
    raw, digest = pack_cloud_local_bundle(helper, archive, ["authenticated"], 170006, now)
    require(len(raw) > original and helper.MAX == original, "SELFTEST_CLOUD_LOCAL_LEGACY_LIMIT")
    try:
        helper.make_bundle(archive, ["authenticated"], 170006, now)
    except ValueError:
        pass
    else:
        raise RehearsalError("SELFTEST_LEGACY_OVERSIZE_ACCEPTED")
    try:
        pack_cloud_local_bundle(helper, b"x" * (CLOUD_LOCAL_ARCHIVE_MAX + 1), ["authenticated"], 170006, now)
    except RehearsalError as exc:
        require(str(exc) == "CLOUD_LOCAL_ARCHIVE_SIZE_REJECTED" and helper.MAX == original,
                "SELFTEST_CLOUD_LOCAL_ARCHIVE_CAP")
    else:
        raise RehearsalError("SELFTEST_CLOUD_LOCAL_OVERSIZE_ARCHIVE_ACCEPTED")
    protected = {"GITHUB_ACTIONS":"true", "GITHUB_REF":"refs/heads/main",
                 "GITHUB_REPOSITORY":"sstdevelopaminno/CpIPOS",
                 "GITHUB_EVENT_NAME":"workflow_dispatch", "CPI_SCHEMA_PREFLIGHT_ENABLED":"true"}
    old_umask = os.umask(0o077)
    try:
        with tempfile.TemporaryDirectory(prefix="cpi-pos118-cloud-") as folder:
            bundle = Path(folder) / "bundle.json"
            bundle.write_bytes(raw)
            with patch.dict(os.environ, protected, clear=True):
                restored, roles = read_cloud_local_bundle(helper, bundle, digest)
                require(restored == archive and roles == ["authenticated"] and helper.MAX == original,
                        "SELFTEST_CLOUD_LOCAL_ROUNDTRIP")
                for candidate, code in ((bundle.with_name("other.json"), "CLOUD_LOCAL_BUNDLE_PATH_REJECTED"),):
                    try:
                        read_cloud_local_bundle(helper, candidate, digest)
                    except RehearsalError as exc:
                        require(str(exc) == code, "SELFTEST_CLOUD_LOCAL_WRONG_REJECTION")
                    else:
                        raise RehearsalError("SELFTEST_CLOUD_LOCAL_UNSAFE_PATH")
                bundle.chmod(0o644)
                try:
                    read_cloud_local_bundle(helper, bundle, digest)
                except RehearsalError as exc:
                    require(str(exc) == "CLOUD_LOCAL_BUNDLE_PERMISSIONS_REJECTED", "SELFTEST_CLOUD_LOCAL_PERMISSIONS")
                else:
                    raise RehearsalError("SELFTEST_CLOUD_LOCAL_PUBLIC_FILE_ACCEPTED")
                finally:
                    bundle.chmod(0o600)
                try:
                    read_cloud_local_bundle(helper, bundle, "0" * 64)
                except ValueError:
                    require(helper.MAX == original, "SELFTEST_CLOUD_LOCAL_LIMIT_RESTORE")
                else:
                    raise RehearsalError("SELFTEST_CLOUD_LOCAL_BAD_HASH")
                with bundle.open("wb") as out:
                    out.truncate(CLOUD_LOCAL_BUNDLE_MAX + 1)
                try:
                    read_cloud_local_bundle(helper, bundle, digest)
                except RehearsalError as exc:
                    require(str(exc) == "CLOUD_LOCAL_BUNDLE_SIZE_REJECTED", "SELFTEST_CLOUD_LOCAL_SIZE")
                else:
                    raise RehearsalError("SELFTEST_CLOUD_LOCAL_OVERSIZE_ACCEPTED")
            with patch.dict(os.environ, {"GITHUB_ACTIONS":"false"}, clear=True):
                try:
                    read_cloud_local_bundle(helper, bundle, digest)
                except RehearsalError as exc:
                    require(str(exc) == "PROTECTED_CLOUD_LOCAL_REQUIRED", "SELFTEST_CLOUD_LOCAL_PROTECTION")
                else:
                    raise RehearsalError("SELFTEST_CLOUD_LOCAL_UNPROTECTED_ACCEPTED")
            for forbidden in ("PGPASSWORD", "CPI_POS118_ONE_SHOT_ROLE_ISSUER", "CPI_POS118_SCHEMA_EXPORT_01"):
                with patch.dict(os.environ, {**protected, forbidden:"synthetic-only"}, clear=True):
                    try:
                        read_cloud_local_bundle(helper, bundle, digest)
                    except RehearsalError as exc:
                        require(str(exc) in ("CLOUD_LOCAL_CREDENTIAL_INPUT_REJECTED", "CLOUD_LOCAL_SHARD_INPUT_REJECTED"),
                                "SELFTEST_CLOUD_LOCAL_FORBIDDEN")
                    else:
                        raise RehearsalError("SELFTEST_CLOUD_LOCAL_SECRET_ACCEPTED")
    finally:
        os.umask(old_umask)
    print("POS118_CLOUD_LOCAL_BUNDLE_SELFTEST_PASS", flush=True)

def require_protected_export():
    require(os.environ.get("GITHUB_ACTIONS")=="true" and
            os.environ.get("GITHUB_REF")=="refs/heads/main" and
            os.environ.get("GITHUB_REPOSITORY")=="sstdevelopaminno/CpIPOS" and
            os.environ.get("GITHUB_EVENT_NAME")=="workflow_dispatch" and
            os.environ.get("CPI_SCHEMA_PREFLIGHT_ENABLED")=="true" and
            os.environ.get("CPI_POS118_PRIVATE_EXPORT_ENABLED")=="true",
            "PROTECTED_MAIN_EXPORT_REQUIRED")
    require(not any(os.environ.get(k) for k in ("CPI_SCHEMA_DATABASE_URL","DATABASE_URL","PGPASSWORD","SUPABASE_DB_PASSWORD","SUPABASE_ACCESS_TOKEN")),
            "PRODUCTION_CREDENTIAL_INPUT_REJECTED")

def read_protected_export(helper):
    require_protected_export()
    expected=os.environ.get("CPI_POS118_EXPORT_SHA256","")
    try:
        archive,roles=helper.unpack(helper.read_shards(),expected,dt.datetime.now(dt.timezone.utc))
    finally:
        for i in range(1,helper.COUNT+1):
            os.environ.pop(f"{helper.PREFIX}{i:02d}",None)
    print("POS118_PROTECTED_PRIVATE_SCHEMA_BUNDLE_VERIFIED",flush=True)
    return archive,roles

def upload_windows_protected():
    # Owner action only, after trusted workflow is merged to main. No Docker;
    # reuse the existing exactly pinned masked capture + protected environment
    # handoff, never expose password or create a new database role.
    require(os.name=="nt" and sys.stderr.isatty() and not (os.environ.get("CI") or os.environ.get("GITHUB_ACTIONS")),
            "TRUSTED_WINDOWS_ADMIN_REQUIRED")
    local=run(["git","rev-parse","HEAD"],"LOCAL_MAIN_CHECK_FAILED").decode().strip()
    origin=run(["git","remote","get-url","origin"],"ORIGIN_CHECK_FAILED").decode().strip()
    require(origin in ("https://github.com/sstdevelopaminno/CpIPOS.git","https://github.com/sstdevelopaminno/CpIPOS",
                       "git@github.com:sstdevelopaminno/CpIPOS.git","ssh://git@github.com/sstdevelopaminno/CpIPOS.git"),
            "ORIGIN_REPOSITORY_MISMATCH")
    remote=run(["git","ls-remote","origin","refs/heads/main"],"REMOTE_MAIN_CHECK_FAILED",timeout=45).decode().split()
    require(len(remote)==2 and remote[0]==local and remote[1]=="refs/heads/main","REVIEWED_MAIN_CHECKOUT_REQUIRED")
    # Verify this filename is present at exact main, rather than an unreviewed checkout.
    require(run(["git","show","HEAD:scripts/ops/rehearse-pos118-shift-schema.py"],"MAIN_RUNNER_MISSING")==Path(__file__).read_bytes().replace(b"\r\n",b"\n"),
            "MAIN_RUNNER_CONTENT_MISMATCH")
    require(not run(["git","status","--porcelain","--untracked-files=no"],"WORKTREE_CHECK_FAILED").strip(),"TRACKED_WORKTREE_DIRTY")
    win=load_pinned_python(ROOT/WIN_EXPORT_PATH,WIN_EXPORT_HASH,"WINDOWS_EXPORTER_HASH_MISMATCH","trusted_windows_exporter")
    data=checked_python_source(ROOT/HELPER_PATH,HELPER_HASH,"BUNDLE_HELPER_HASH_MISMATCH")
    pg=Path(os.environ["USERPROFILE"])/"Downloads"/"CPI-PG17"/"pgsql"/"bin"
    gh=Path(os.environ["ProgramFiles"])/"GitHub CLI"/"gh.exe"
    require(gh.is_file(),"EXISTING_GITHUB_CLI_REQUIRED")
    with tempfile.TemporaryDirectory(prefix="CPI-POS118-PROTECTED-",dir=os.environ["LOCALAPPDATA"]) as directory:
        work=Path(directory)
        win.restrict_windows_directory(work)
        win.validate_clients(pg,work)
        win.obtain_supabase_ca(work)
        win.run([gh,"auth","status","--hostname","github.com"],env=win.clean_env(),work=work,timeout=20,code="EXISTING_GITHUB_AUTH_REQUIRED")
        canonical=work/"pos118-private-schema-bundle.py"
        canonical.write_bytes(data)
        password=win.validate_database_password(win.prompt_masked_secret(
            "Enter the existing authorized Primary password (schema-only read-only capture, protected GitHub handoff).",
            "DATABASE_PASSWORD_INPUT_CANCELLED"))
        try:
            version=win.capture(pg,password,work)
        finally:
            del password
        digest=win.handoff(canonical,version,work,gh)
    print("PRIVATE_EXPORT_UPLOAD_PASS",flush=True)
    print("PRIVATE_EXPORT_BUNDLE_SHA256="+digest,flush=True)

def capture_local_windows(helper):
    require(os.name == "nt" and sys.stderr.isatty() and not (os.environ.get("CI") or os.environ.get("GITHUB_ACTIONS")), "TRUSTED_WINDOWS_ADMIN_REQUIRED")
    path = ROOT / WIN_EXPORT_PATH
    win=load_pinned_python(path,WIN_EXPORT_HASH,"WINDOWS_EXPORTER_HASH_MISMATCH","trusted_windows_exporter")
    pg = Path(os.environ["USERPROFILE"]) / "Downloads" / "CPI-PG17" / "pgsql" / "bin"
    with tempfile.TemporaryDirectory(prefix="CPI-POS118-LOCAL-", dir=os.environ["LOCALAPPDATA"]) as directory:
        work=Path(directory)
        win.restrict_windows_directory(work)
        win.validate_clients(pg,work)
        win.obtain_supabase_ca(work)
        password=win.validate_database_password(win.prompt_masked_secret(
            "Enter the existing authorized Primary password (local read-only schema capture only). Never send it in chat.",
            "DATABASE_PASSWORD_INPUT_CANCELLED"))
        try:
            version=win.capture(pg,password,work)
        finally:
            del password
        helper.validate_toc((work/"toc").read_text())
        require((work/"schema.dump").stat().st_size <= helper.MAX, "SCHEMA_ARCHIVE_TOO_LARGE")
        raw=helper.make_bundle((work/"schema.dump").read_bytes(),json.loads((work/"roles.json").read_text()),
                               int(version),dt.datetime.now(dt.timezone.utc))
        # No handoff/upload: all archive data stays local, then enters disconnected Docker only.
        data,roles=helper.unpack(raw,sha(raw),dt.datetime.now(dt.timezone.utc))
    print("POS118_PRIMARY_READONLY_SCHEMA_CAPTURE_PASS",flush=True)
    return data,roles

def selftest():
    m=gitfile(MID_COMMIT,MID_PATH,MID_HASH) if "--pins" in sys.argv else b"-- test\nBEGIN;\nselect 1;\nCOMMIT;\n"
    e=gitfile(EXP_COMMIT,EXP_PATH,EXP_HASH)
    r=gitfile(EXP_COMMIT,RB_PATH,RB_HASH)
    body(m); body(e); body(r)
    p2=gitfile(EXP_COMMIT,P2_PATH,P2_HASH)
    if "--pins" in sys.argv:
        previous,current=correction_sources(m,e,p2)
        edit=gitfile(EDIT_COMMIT,EDIT_PATH,EDIT_HASH)
        baseline,edit_source=expense_edit_sources(e,edit)
        responses=iter(source.hex().encode("ascii")+b"\n" for _,source in baseline)
        verify_expense_edit_sources(lambda *_:next(responses),baseline)
        responses=iter((edit_source.hex().encode("ascii")+b"\n",b"t\n"))
        verify_expense_edit_installed(lambda *_:next(responses),edit_source)
        try:
            verify_expense_edit_sources(lambda *_:b"00",baseline)
        except RehearsalError:
            pass
        else:
            raise RehearsalError("EDIT_SELFTEST_SOURCE_DRIFT_ACCEPTED")
        for expected in (previous,current):
            responses=iter(source.hex().encode("ascii")+b"\n" for _,source in expected)
            verify_correction_sources(lambda *_:next(responses),expected)
        try:
            verify_correction_sources(lambda *_:b"00",previous)
        except RehearsalError:
            pass
        else:
            raise RehearsalError("P2_SELFTEST_SOURCE_DRIFT_ACCEPTED")
    else:
        body(p2)
    for bad in (b"BEGIN;\nSELECT 1;\n",b"BEGIN;\nCOMMIT;\nSELECT 1;\n",b"BEGIN;\nCOMMIT;\nBEGIN;\nCOMMIT;\n"):
        try: body(bad)
        except RehearsalError: pass
        else: raise RehearsalError("SELFTEST_UNSAFE_TRANSACTION")
    load_helper()
    validate_role_names(["fixture_role","supabase_fixture"])
    for bad in (["pg_reserved"],["postgres"],["bad;DROP"],["same","same"]):
        try: validate_role_names(bad)
        except RehearsalError: pass
        else: raise RehearsalError("SELFTEST_ROLE_VALIDATION_FAILED")
    require(b'NOLOGIN NOSUPERUSER NOCREATEDB NOCREATEROLE NOREPLICATION NOBYPASSRLS' in role_create_sql(["fixture_role"]),"SELFTEST_ROLE_FLAGS_FAILED")
    require(local_failure_class(b'ERROR: Superuser owned event trigger must execute a superuser owned function')=="EVENT_TRIGGER_OWNER_CONTEXT","SELFTEST_EVENT_TRIGGER_CONTEXT_FAILED")
    require(local_failure_class(b'ERROR: permission denied; sensitive_schema')=="INSUFFICIENT_PRIVILEGE","SELFTEST_DIAGNOSTIC_FAILED")
    require(local_failure_class(b'ERROR: role name is reserved')=="RESERVED_ROLE","SELFTEST_DIAGNOSTIC_FAILED")
    require(local_failure_class(b'ERROR: can only create extension in database postgres')=="CRON_DATABASE_MISMATCH","SELFTEST_DIAGNOSTIC_FAILED")
    require(local_failure_class(b'pg_restore: error: could not execute query: ERROR: invalid value for parameter "private_name"\nCommand was: CREATE EXTENSION secret;')=="CONFIGURATION","SELFTEST_ERROR_HEADER_ONLY_FAILED")
    require(restore_object_kind(b'pg_restore: from TOC entry 42; 1259 123 TABLE ATTACH private_schema private_table owner\npg_restore: error: failed')=="TABLE_ATTACH","SELFTEST_RESTORE_TOC_FAILED")
    require(restore_object_kind(b'pg_restore: from TOC entry 42; 1259 123 PRIVATE_SECRET name')=="UNKNOWN","SELFTEST_RESTORE_TOC_ALLOWLIST_FAILED")
    require(restore_sqlstate(b'psql:<stdin>:125: ERROR:  42P06: schema "private_name" already exists')==("42P06",125),"SELFTEST_RESTORE_SQLSTATE_FAILED")
    require(restore_sqlstate(b'Command was: ERROR:  42P06: private name')==("UNAVAILABLE",0),"SELFTEST_RESTORE_SQLSTATE_SPOOF_FAILED")
    sample="; Header\n1; 1259 1 TABLE public x postgres\n2; 3466 2 EVENT TRIGGER - ensure_rls postgres\n3; 0 0 COMMENT - EVENT TRIGGER ensure_rls postgres\n"
    plan=event_trigger_restore_plan(sample)
    require(plan is not None and [len(v) for v in plan]==[1,1,1]
            and b"EVENT TRIGGER - ensure_rls postgres" in plan[1][0],
            "SELFTEST_EVENT_TRIGGER_PLAN_FAILED")
    require(event_trigger_restore_plan(sample.replace("ensure_rls postgres","other_trigger supabase_admin")) is None,
            "SELFTEST_EVENT_TRIGGER_UNRELATED_PLAN_FAILED")
    try:
        event_trigger_restore_plan(sample+"4; 3466 4 EVENT TRIGGER - ensure_rls postgres\n")
    except RehearsalError:
        pass
    else:
        raise RehearsalError("SELFTEST_EVENT_TRIGGER_DUPLICATE_PLAN_FAILED")
    global run
    real_run=run
    seen=[]
    try:
        run=lambda args,*_:seen.append(args)
        docker_exec("cpi-pos118-rehearsal-0123456789abcdef",["-u","postgres","psql"],"TEST")
        require(seen==[["docker","exec","-i","-u","postgres","cpi-pos118-rehearsal-0123456789abcdef","psql"]],"SELFTEST_DOCKER_OPTION_ORDER_FAILED")
    finally:
        run=real_run
    if os.name == "posix":
        cloud_local_bundle_selftest()
    checked_python_source(ROOT / WIN_EXPORT_PATH,WIN_EXPORT_HASH,"WINDOWS_EXPORTER_HASH_MISMATCH")
    print("POS118_REHEARSAL_SOURCE_VALIDATION_PASS")

def validate_role_names(roles):
    require(isinstance(roles,list) and len(roles)<=500 and all(
        isinstance(v,str) and re.fullmatch(r"[A-Za-z_][A-Za-z_0-9]{0,62}",v)
        and not v.startswith("pg_") and v!="postgres" for v in roles
    ) and len(set(roles))==len(roles),"ROLE_NAME_REJECTED")

def require_local_docker():
    host=run(["docker","context","inspect","--format","{{.Endpoints.docker.Host}}"],"LOCAL_DOCKER_REQUIRED").decode().strip()
    require(host.startswith("unix://") or host.startswith("npipe://"),"REMOTE_DOCKER_REJECTED")
    run(["docker","image","inspect",IMAGE],"PINNED_DOCKER_IMAGE_REQUIRED",timeout=20)

def docker_exec(name,args,code,data=None,timeout=120):
    require(re.fullmatch(r"cpi-pos118-rehearsal-[a-f0-9]{16}",name) is not None,"LOCAL_CONTAINER_NAME_REJECTED")
    # Docker exec options must precede the container identifier.
    options=["-u","postgres"] if args[:2]==["-u","postgres"] else []
    return run(["docker","exec","-i"]+options+[name]+args[len(options):],code,data,timeout)

def require_disconnected(name):
    require(re.fullmatch(r"cpi-pos118-rehearsal-[a-f0-9]{16}",name) is not None,"LOCAL_CONTAINER_NAME_REJECTED")
    info=json.loads(run(["docker","inspect",name],"CONTAINER_INSPECT_FAILED"))[0]
    pinned=json.loads(run(["docker","image","inspect",IMAGE],"PINNED_DOCKER_IMAGE_REQUIRED"))[0]
    require(info["Image"]==pinned["Id"] and info["HostConfig"]["NetworkMode"]=="none"
            and not info["HostConfig"].get("Binds") and not info["HostConfig"].get("PortBindings")
            and not info["HostConfig"].get("Privileged")
            and all(m.get("Type")=="volume" for m in info.get("Mounts",[])),
            "LOCAL_CONTAINER_ISOLATION_REJECTED")

@contextmanager
def disconnected_container():
    name="cpi-pos118-rehearsal-"+secrets.token_hex(8)
    created=False
    try:
        run(["docker","run","--rm","-d","--network","none","--name",name,
             "-e","POSTGRES_PASSWORD=synthetic-test-only",IMAGE],"DISCONNECTED_CONTAINER_START_FAILED",timeout=600)
        created=True
        engine_ready=False
        for _ in range(120):
            try:
                docker_exec(name,["pg_isready","-h","127.0.0.1","-U","postgres"],"WAIT_DB",timeout=5)
                time.sleep(2)
                docker_exec(name,["pg_isready","-h","127.0.0.1","-U","postgres"],"WAIT_DB",timeout=5)
                engine_ready=True;break
            except RehearsalError:
                time.sleep(1)
        require(engine_ready,"DISCONNECTED_DB_NOT_READY")
        require_disconnected(name)
        yield name
    finally:
        if created:
            run(["docker","rm","-f",name],"DISPOSABLE_CLEANUP_FAILED",timeout=30)

def local_sql(name,data,code,database=DB,admin=False):
    args=["psql","-Xw","-qAt","-v","ON_ERROR_STOP=1","-U",
          "supabase_admin" if admin else "postgres","-d",database]
    if admin:
        args=["-u","postgres"]+args
    return docker_exec(name,args,code,data)

def ensure_local_admin(name):
    # Only a pinned, freshly created, network-none Docker container is eligible.
    # Its local socket may require peer auth; never alter external/host auth.
    require_disconnected(name)
    proof=b"SELECT current_user='supabase_admin' AND rolsuper FROM pg_roles WHERE rolname=current_user;\n"
    try:
        if local_sql(name,proof,"LOCAL_ADMIN_PROBE_FAILED","postgres",True).strip()==b"t":
            return
    except RehearsalError:
        pass
    paths=local_sql(name,b"SHOW hba_file; SHOW data_directory;\n","LOCAL_ADMIN_PATHS_FAILED","postgres").decode().splitlines()
    require(len(paths)==2 and all(re.fullmatch(r"/[A-Za-z0-9_./-]+",v) and ".." not in v for v in paths),"LOCAL_ADMIN_PATH_REJECTED")
    docker_exec(name,["-u","postgres","sh","-eu","-c",
        'test -f "$1"; tmp="$(mktemp "${1}.cpi-restore.XXXXXX")"; '
        '{ printf "%s\n" "local all supabase_admin trust"; cat "$1"; } >"$tmp"; '
        'chmod 0600 "$tmp"; mv "$tmp" "$1"; pg_ctl -D "$2" reload',
        "sh",*paths],"LOCAL_ADMIN_SOCKET_SETUP_FAILED")
    time.sleep(1)
    require(local_sql(name,proof,"LOCAL_ADMIN_PROBE_FAILED","postgres",True).strip()==b"t","LOCAL_ADMIN_NOT_VERIFIED")

def existing_roles(name):
    return set(local_sql(name,b"SELECT rolname FROM pg_roles;\n","LOCAL_ROLE_INVENTORY_FAILED","postgres").decode().splitlines())

def role_create_sql(roles):
    validate_role_names(roles)
    return ("BEGIN;\n"+"".join(
        f'CREATE ROLE "{v}" NOLOGIN NOSUPERUSER NOCREATEDB NOCREATEROLE NOREPLICATION NOBYPASSRLS;\n'
        for v in roles)+"COMMIT;\n").encode()

def bootstrap_roles(name,roles):
    validate_role_names(roles)
    missing=sorted(set(roles)-existing_roles(name))
    if missing:
        ensure_local_admin(name)
        local_sql(name,role_create_sql(missing),"LOCAL_ROLE_BOOTSTRAP_FAILED","postgres",True)
        quoted=",".join("'"+v+"'" for v in missing)
        proof=f"""SELECT count(*)={len(missing)} AND bool_and(
          NOT rolcanlogin AND NOT rolsuper AND NOT rolcreatedb AND NOT rolcreaterole
          AND NOT rolreplication AND NOT rolbypassrls AND NOT EXISTS(
            SELECT 1 FROM pg_auth_members WHERE member=r.oid OR roleid=r.oid))
          FROM pg_roles r WHERE rolname IN ({quoted});\n""".encode()
        require(local_sql(name,proof,"LOCAL_ROLE_PROOF_FAILED","postgres",True).strip()==b"t","LOCAL_ROLE_PRIVILEGE_REJECTED")
    require(set(roles)<=existing_roles(name),"LOCAL_ROLE_MANIFEST_INCOMPLETE")
    print("POS118_LOCAL_ROLE_RESTORE_PASS",flush=True)

def fresh_cron_local_database(name):
    # The image initializes a bootstrap postgres database, and pg_cron only
    # installs in cron.database_name (postgres). Recreate that database from
    # template0 ONLY inside this verified new disconnected container; do not
    # merge the archive into preinstalled schemas or change the migration actor.
    require_disconnected(name)
    ensure_local_admin(name)
    proof=local_sql(name,b"""SELECT current_database()='template1'
        AND current_setting('cron.database_name',true)='postgres'
        AND current_user='supabase_admin'
        AND EXISTS(SELECT 1 FROM pg_roles WHERE rolname=current_user AND rolsuper);
        ""","LOCAL_CRON_DATABASE_PROBE_FAILED","template1",True).strip()
    require(proof==b"t","LOCAL_CRON_DATABASE_CONFIG_REJECTED")
    # No SQL is sent to Primary: the local Docker name, pinned image, network,
    # mounts, socket admin and fixed template1 context were verified above.
    local_sql(name,b"""ALTER DATABASE postgres WITH ALLOW_CONNECTIONS false;
        DROP DATABASE postgres WITH (FORCE);
        CREATE DATABASE postgres WITH OWNER postgres TEMPLATE template0;
        ""","LOCAL_DB_RESET_FAILED","template1",True)
    proof=local_sql(name,b"""SELECT current_database()='postgres'
        AND current_setting('cron.database_name',true)=current_database()
        AND current_user='postgres'
        AND (SELECT datdba=(SELECT oid FROM pg_roles WHERE rolname='postgres')
             FROM pg_database WHERE datname=current_database())
        AND NOT EXISTS(SELECT 1 FROM pg_extension WHERE extname<>'plpgsql');
        ""","LOCAL_EMPTY_CRON_DATABASE_PROBE_FAILED").strip()
    require(proof==b"t","LOCAL_EMPTY_CRON_DATABASE_REJECTED")
    print("POS118_FRESH_CRON_DATABASE_PASS",flush=True)

def render_restore_sql(name,archive):
    # Same pinned pg_restore, same archive, full schema-only SQL. No disk,
    # no artifact, network-none Docker only. Output is private in-memory.
    require_disconnected(name)
    sql=docker_exec(name,["pg_restore","--schema-only","--no-publications","--no-subscriptions",
                          "--file=-"],"LOCAL_RESTORE_DIAGNOSTIC_RENDER_FAILED",archive,timeout=90)
    require(0 < len(sql) <= 64*1024*1024,"LOCAL_RESTORE_DIAGNOSTIC_RENDER_BOUNDS")
    return sql

def replay_restore_sql(name,sql,as_original_owner=False):
    require_disconnected(name)
    ensure_local_admin(name)
    # ON_ERROR_STOP means the first error still fails, rather than executing
    # the rest of the archive. Verbose psql diagnostics expose SQLSTATE locally,
    # but run() prints ONLY allowlisted class, object kind, SQLSTATE and line.
    return docker_exec(name,["-u","postgres","psql","-Xw","-qAt","-v","ON_ERROR_STOP=1",
        "-v","VERBOSITY=verbose","-U","postgres" if as_original_owner else "supabase_admin","-d",DB],
        "LOCAL_RESTORE_DIAGNOSTIC_SQL_FAILED",sql,timeout=180)

def diagnose_failed_archive(archive,roles,helper):
    # One bounded diagnostic replay in a separate freshly bootstrapped,
    # network-none cluster. Never retry capture/issuer or run candidate SQL.
    # Even if this replay succeeds, the original native restore remains FAIL.
    print("POS118_LOCAL_RESTORE_DIAGNOSTIC_REPLAY_START",flush=True)
    try:
        with disconnected_container() as name:
            toc=docker_exec(name,["pg_restore","--list"],"ARCHIVE_TOC_READ_FAILED",archive).decode()
            helper.validate_toc(toc)
            bootstrap_roles(name,roles)
            fresh_cron_local_database(name)
            try:
                restore_archive_with_original_event_owner(name,archive,toc,diagnostic=True)
            except RestoreProcessError as exc:
                print("POS118_LOCAL_RESTORE_DIAGNOSTIC_REPLAY_FAILED",flush=True)
                print("POS118_LOCAL_RESTORE_DIAGNOSTIC_CATEGORY="+exc.category,flush=True)
                return exc.sqlstate
            print("POS118_LOCAL_RESTORE_DIAGNOSTIC_NOT_REPRODUCED",flush=True)
            return "NOT_REPRODUCED"
    except RehearsalError:
        print("POS118_LOCAL_RESTORE_DIAGNOSTIC_UNAVAILABLE",flush=True)
        return "UNAVAILABLE"

def restore_archive_once(name,archive,synthetic=False):
    require_disconnected(name)
    ensure_local_admin(name)
    return docker_exec(name,["-u","postgres","pg_restore","-w","-U","supabase_admin",
            "--exit-on-error","--schema-only","--no-publications","--no-subscriptions",
            "--verbose","-d",DB],
            "SYNTHETIC_FULL_SCHEMA_RESTORE_FAILED" if synthetic else "FULL_SCHEMA_RESTORE_FAILED",archive,timeout=300)

def event_trigger_restore_plan(toc):
    # Run #36: the first failed object was EVENT_TRIGGER. Read-only catalog
    # shows the single ensure_rls entry and its function owned by ordinary
    # postgres. Supautils rejects creating a superuser event trigger around a
    # non-superuser-owned function. Preserve its original creator, and every
    # other archive entry and owner, instead of elevating postgres or skipping it.
    entries=[line.encode("utf-8") for line in toc.splitlines()
             if line.strip() and not line.startswith(";")]
    target=[i for i,line in enumerate(entries) if re.fullmatch(
        rb"\d+;\s+\d+\s+\d+\s+EVENT TRIGGER - ensure_rls postgres",line)]
    require(len(target)<=1,"EVENT_TRIGGER_RESTORE_PLAN_AMBIGUOUS")
    if not target:
        return None
    i=target[0]
    return entries[:i],entries[i:i+1],entries[i+1:]


def restore_archive_segment(name,archive,entries,synthetic=False,as_original_owner=False,diagnostic=False):
    if not entries:
        return
    require_disconnected(name)
    ensure_local_admin(name)
    if as_original_owner:
        require(len(entries)==1 and re.fullmatch(
            rb"\d+;\s+\d+\s+\d+\s+EVENT TRIGGER - ensure_rls postgres",entries[0]) is not None,
            "EVENT_TRIGGER_ORIGINAL_OWNER_SCOPE_REJECTED")
    # Only the validated TOC list is transiently buffered in the new
    # container's RAM filesystem. Archive bytes remain streamed through stdin,
    # are never uploaded/output, and the list is removed even on failure.
    listing=b"\n".join(entries)+b"\n"
    require(0 < len(listing) <= 8*1024*1024,"EVENT_TRIGGER_RESTORE_TOC_BOUNDS")
    script="""list=$(mktemp /dev/shm/cpi-pos118-toc.XXXXXX)
trap 'rm -f "$list"' EXIT
dd bs="$1" count=1 iflag=fullblock status=none of="$list"
test "$(wc -c < "$list")" -eq "$1"
shift
pg_restore --use-list="$list" "$@"
"""
    args=["-u","postgres","sh","-eu","-c",script,"sh",str(len(listing)),
          "--exit-on-error","--schema-only","--no-publications","--no-subscriptions",
          "--verbose"]
    if diagnostic:
        args.extend(["--file=-"])
    else:
        args.extend(["-w","-U","postgres" if as_original_owner else "supabase_admin","-d",DB])
    if as_original_owner:
        # Exactly one EVENT TRIGGER item: postgres creates it as postgres.
        # Suppress only the redundant ALTER OWNER for that same owner.
        # All other items keep normal ownership/ACL restoration.
        args.append("--no-owner")
    if diagnostic:
        sql=docker_exec(name,args,"LOCAL_RESTORE_DIAGNOSTIC_RENDER_FAILED",listing+archive,timeout=90)
        require(0 < len(sql) <= 64*1024*1024,"LOCAL_RESTORE_DIAGNOSTIC_RENDER_BOUNDS")
        replay_restore_sql(name,sql,as_original_owner=as_original_owner)
    else:
        docker_exec(name,args,"SYNTHETIC_FULL_SCHEMA_RESTORE_FAILED" if synthetic else
                    "FULL_SCHEMA_RESTORE_FAILED",listing+archive,timeout=300)


def verify_ensure_rls_context(name,after=False):
    require_disconnected(name)
    proof=local_sql(name,b"""SELECT current_user='postgres'
          AND NOT (SELECT rolsuper FROM pg_roles WHERE rolname=current_user)
          AND EXISTS(SELECT 1 FROM pg_proc p JOIN pg_roles r ON r.oid=p.proowner
            WHERE p.oid=to_regprocedure('public.rls_auto_enable()')
            AND r.rolname='postgres' AND NOT r.rolsuper AND p.prosecdef
            AND p.prorettype='event_trigger'::regtype);
          ""","EVENT_TRIGGER_ORIGINAL_ACTOR_PROBE_FAILED").strip()
    require(proof==b"t","EVENT_TRIGGER_ORIGINAL_ACTOR_REJECTED")
    if after:
        proof=local_sql(name,b"""SELECT count(*)=1 AND bool_and(
          t.evtevent='ddl_command_end' AND t.evtenabled='O'
          AND t.evtfoid=to_regprocedure('public.rls_auto_enable()')
          AND t.evttags @> ARRAY['CREATE TABLE','CREATE TABLE AS','SELECT INTO']
          AND cardinality(t.evttags)=3 AND r.rolname='postgres' AND NOT r.rolsuper)
          FROM pg_event_trigger t JOIN pg_roles r ON r.oid=t.evtowner
          WHERE t.evtname='ensure_rls';
          ""","EVENT_TRIGGER_RESTORED_OWNER_PROBE_FAILED").strip()
        require(proof==b"t","EVENT_TRIGGER_RESTORED_OWNER_REJECTED")
        print("POS118_EVENT_TRIGGER_ORIGINAL_OWNER_PASS",flush=True)


def restore_archive_with_original_event_owner(name,archive,toc,synthetic=False,diagnostic=False):
    plan=event_trigger_restore_plan(toc)
    if plan is None:
        if diagnostic:
            return replay_restore_sql(name,render_restore_sql(name,archive))
        return restore_archive_once(name,archive,synthetic)
    before,event,after=plan
    # Every TOC entry is processed exactly once in its original order.
    restore_archive_segment(name,archive,before,synthetic,diagnostic=diagnostic)
    verify_ensure_rls_context(name)
    restore_archive_segment(name,archive,event,synthetic,as_original_owner=True,diagnostic=diagnostic)
    restore_archive_segment(name,archive,after,synthetic,diagnostic=diagnostic)
    verify_ensure_rls_context(name,after=True)


def restore_local_schema(name,archive,roles,helper,synthetic=False):
    validate_role_names(roles)
    toc=docker_exec(name,["pg_restore","--list"],"ARCHIVE_TOC_READ_FAILED",archive).decode()
    helper.validate_toc(toc)
    bootstrap_roles(name,roles)
    fresh_cron_local_database(name)
    # Preserve archive owners and every ACL/default ACL. The isolated
    # bootstrap admin restores the archive except the one verified trigger
    # created by its original ordinary postgres owner. No migration actor change.
    try:
        restore_archive_with_original_event_owner(name,archive,toc,synthetic)
    except RestoreProcessError:
        if not synthetic:
            diagnose_failed_archive(archive,roles,helper)
        raise
    print("POS118_FULL_SCHEMA_ONLY_RESTORE_PASS",flush=True)

# Public extension definitions from the approved read-only catalog inspection
# of CpiPOS-001 on 2026-12-26. Test version/schema explicitly in the fixture,
# not merely whether an extension name exists.
EXPECTED_EXTENSIONS = {
    "btree_gist":("1.7","public"),
    "http":("1.6","extensions"),
    "pg_cron":("1.6.4","pg_catalog"),
    "pg_net":("0.20.0","extensions"),
    "pg_stat_statements":("1.11","extensions"),
    "pg_trgm":("1.6","extensions"),
    "pgcrypto":("1.3","extensions"),
    "plpgsql":("1.0","pg_catalog"),
    "supabase_vault":("0.3.1","vault"),
    "uuid-ossp":("1.1","extensions"),
}

def verify_synthetic_extension_profile(name):
    codes=local_sql(name,b"""SELECT e.extname || ':' || e.extversion || ':' || n.nspname
        FROM pg_extension e JOIN pg_namespace n ON n.oid=e.extnamespace ORDER BY e.extname;
        ""","SYNTHETIC_EXTENSION_PROFILE_PROBE_FAILED").decode().splitlines()
    observed={row.split(":",2)[0]:tuple(row.split(":",2)[1:]) for row in codes}
    mismatches=[key for key,value in EXPECTED_EXTENSIONS.items() if observed.get(key)!=value]
    # Known fixture extension names only; do not log raw catalog fields.
    for key in mismatches:
        print("POS118_SYNTHETIC_EXTENSION_PROFILE_MISMATCH="+key,flush=True)
    require(not mismatches,"SYNTHETIC_EXTENSION_PROFILE_REJECTED")
    print("POS118_SYNTHETIC_EXACT_EXTENSION_PROFILE_PASS",flush=True)

def synthetic_restore_smoke():
    # Fixed synthetic fixture; no secrets, private archive, remote DB, or production SQL.
    require(os.name=="posix" and os.environ.get("GITHUB_ACTIONS")=="true"
            and os.environ.get("GITHUB_REPOSITORY")=="sstdevelopaminno/CpIPOS","SYNTHETIC_CI_REQUIRED")
    require(not any(k.startswith(("CPI_SCHEMA_DATABASE_URL","CPI_POS118_ONE_SHOT_ROLE_ISSUER",
                                 "CPI_POS118_SCHEMA_EXPORT_","PGPASSWORD","PGPASSFILE","DATABASE_URL","SUPABASE_ACCESS_TOKEN","SUPABASE_DB_PASSWORD")) for k in os.environ),
            "SYNTHETIC_CREDENTIAL_ENV_REJECTED")
    require_local_docker()
    helper=load_helper()
    roles=["cpi_pos118_smoke_grantee","supabase_cpi_pos118_smoke_grantee"]
    # Generate an archive in one fresh isolated cluster, restore in another.
    with disconnected_container() as name:
        existing=existing_roles(name)
        require(not set(roles)&existing,"SYNTHETIC_ROLE_ALREADY_EXISTS")
        # Public native-role names used by the actual issuer, if absent in this image.
        roles += [v for v in ("supabase_read_only_user","cli_login_supabase_read_only_user") if v not in existing]
        bootstrap_roles(name,roles)
        ensure_local_admin(name)
        # Exercise extension definitions present in the live catalog; no private names.
        local_sql(name,b"""
          CREATE SCHEMA IF NOT EXISTS extensions;
          CREATE SCHEMA IF NOT EXISTS vault;
          CREATE EXTENSION IF NOT EXISTS btree_gist WITH SCHEMA public;
          CREATE EXTENSION IF NOT EXISTS http WITH SCHEMA extensions;
          CREATE EXTENSION IF NOT EXISTS pg_cron WITH SCHEMA pg_catalog;
          CREATE EXTENSION IF NOT EXISTS pg_net WITH SCHEMA extensions;
          CREATE EXTENSION IF NOT EXISTS pg_stat_statements WITH SCHEMA extensions;
          CREATE EXTENSION IF NOT EXISTS pg_trgm WITH SCHEMA extensions;
          CREATE EXTENSION IF NOT EXISTS pgcrypto WITH SCHEMA extensions;
          CREATE EXTENSION IF NOT EXISTS supabase_vault WITH SCHEMA vault;
          CREATE EXTENSION IF NOT EXISTS "uuid-ossp" WITH SCHEMA extensions;
          ""","SYNTHETIC_EXTENSION_SETUP_FAILED","postgres",True)
        local_sql(name,b"""CREATE SCHEMA cpi_pos118_smoke;
          CREATE TABLE cpi_pos118_smoke.fixture(id integer);
          GRANT USAGE ON SCHEMA cpi_pos118_smoke TO cpi_pos118_smoke_grantee,supabase_cpi_pos118_smoke_grantee;
          GRANT SELECT ON cpi_pos118_smoke.fixture TO cpi_pos118_smoke_grantee,supabase_cpi_pos118_smoke_grantee;
          ALTER TABLE cpi_pos118_smoke.fixture ENABLE ROW LEVEL SECURITY;
          CREATE POLICY fixture_policy ON cpi_pos118_smoke.fixture FOR SELECT TO cpi_pos118_smoke_grantee USING (id >= 0);
          CREATE TABLE cpi_pos118_smoke.partition_fixture(id integer PRIMARY KEY) PARTITION BY RANGE(id);
          CREATE TABLE cpi_pos118_smoke.partition_child PARTITION OF cpi_pos118_smoke.partition_fixture FOR VALUES FROM (0) TO (10);
          CREATE VIEW cpi_pos118_smoke.fixture_view AS SELECT id FROM cpi_pos118_smoke.fixture;
          ""","SYNTHETIC_FIXTURE_SETUP_FAILED","postgres")
        local_sql(name,b"""CREATE TABLE cpi_pos118_smoke.admin_owned_fixture(id integer);
          GRANT SELECT ON cpi_pos118_smoke.admin_owned_fixture TO postgres WITH GRANT OPTION;
          GRANT SELECT ON cpi_pos118_smoke.admin_owned_fixture TO cpi_pos118_smoke_grantee;
          CREATE FUNCTION cpi_pos118_smoke.noop_event_trigger() RETURNS event_trigger LANGUAGE plpgsql AS $fixture$ BEGIN NULL; END; $fixture$;
          CREATE EVENT TRIGGER cpi_pos118_smoke_ddl ON ddl_command_end EXECUTE FUNCTION cpi_pos118_smoke.noop_event_trigger();
          CREATE EVENT TRIGGER cpi_pos118_smoke_drop ON sql_drop EXECUTE FUNCTION cpi_pos118_smoke.noop_event_trigger();
          ""","SYNTHETIC_GRANTOR_FIXTURE_SETUP_FAILED","postgres",True)
        # Mirror the observed live EVENT_TRIGGER owner/function metadata,
        # not private source text. This function is an inert synthetic stand-in.
        local_sql(name,b"""CREATE FUNCTION public.rls_auto_enable() RETURNS event_trigger
          LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog AS $fixture$ BEGIN NULL; END; $fixture$;
          CREATE EVENT TRIGGER ensure_rls ON ddl_command_end
          WHEN TAG IN ('CREATE TABLE','CREATE TABLE AS','SELECT INTO')
          EXECUTE FUNCTION public.rls_auto_enable();
          ""","SYNTHETIC_PRIVILEGED_EVENT_TRIGGER_SETUP_FAILED")
        verify_ensure_rls_context(name,after=True)
        verify_synthetic_extension_profile(name)
        # Match the real capture: include every non-built-in role, including
        # extension-created owners/grantees, from this synthetic cluster only.
        roles=sorted(v for v in existing_roles(name) if not v.startswith("pg_") and v!="postgres")
        validate_role_names(roles)
        archive=docker_exec(name,["-u","postgres","pg_dump","-w","-U","supabase_admin","--schema-only","--format=custom",
            "--no-publications","--no-subscriptions","postgres"],"SYNTHETIC_ARCHIVE_FAILED",timeout=180)
    # Prove the old native restore really fails on the equivalent fixture
    # before testing the candidate. No production schema or token required.
    with disconnected_container() as name:
        toc=docker_exec(name,["pg_restore","--list"],"ARCHIVE_TOC_READ_FAILED",archive).decode()
        helper.validate_toc(toc)
        require(event_trigger_restore_plan(toc) is not None,"SYNTHETIC_EVENT_TRIGGER_TOC_MISSING")
        bootstrap_roles(name,roles)
        fresh_cron_local_database(name)
        try:
            restore_archive_once(name,archive,synthetic=True)
        except RestoreProcessError as exc:
            require(exc.kind=="EVENT_TRIGGER" and exc.category=="EVENT_TRIGGER_OWNER_CONTEXT",
                    "SYNTHETIC_ORIGINAL_FAILURE_CONTEXT_MISMATCH")
            print("POS118_SYNTHETIC_ORIGINAL_EVENT_TRIGGER_FAILURE_REPRODUCED",flush=True)
        else:
            raise RehearsalError("SYNTHETIC_ORIGINAL_EVENT_TRIGGER_FAILURE_NOT_REPRODUCED")
    with disconnected_container() as name:
        require(not {"cpi_pos118_smoke_grantee","supabase_cpi_pos118_smoke_grantee"}&existing_roles(name),
                "SYNTHETIC_ROLE_ALREADY_EXISTS")
        # Try the original role SQL against the complete synthetic manifest
        # within a rollback-only transaction, then exercise the real bootstrap.
        old="".join(f"""DO $role$ BEGIN IF NOT EXISTS (SELECT 1 FROM pg_roles WHERE rolname='{v}') THEN CREATE ROLE "{v}" NOLOGIN; END IF; END $role$;\n""" for v in roles).encode()
        try:
            local_sql(name,b"BEGIN;\n"+old+b"ROLLBACK;\n","LOCAL_ROLE_RESTORE_FAILED","postgres")
            print("POS118_SYNTHETIC_OLD_ROLE_FAILURE_NOT_REPRODUCED",flush=True)
        except RehearsalError:
            print("POS118_SYNTHETIC_OLD_ROLE_FAILURE_REPRODUCED",flush=True)
        restore_local_schema(name,archive,roles,helper,synthetic=True)
        proof=local_sql(name,b"""SELECT
          (SELECT count(*)=0 FROM cpi_pos118_smoke.fixture)
          AND has_table_privilege('cpi_pos118_smoke_grantee','cpi_pos118_smoke.fixture','SELECT')
          AND has_table_privilege('supabase_cpi_pos118_smoke_grantee','cpi_pos118_smoke.fixture','SELECT')
          AND (SELECT relowner=(SELECT oid FROM pg_roles WHERE rolname='postgres') FROM pg_class WHERE oid='cpi_pos118_smoke.fixture'::regclass)
          AND (SELECT relowner=(SELECT oid FROM pg_roles WHERE rolname='supabase_admin') FROM pg_class WHERE oid='cpi_pos118_smoke.admin_owned_fixture'::regclass)
          AND has_table_privilege('postgres','cpi_pos118_smoke.admin_owned_fixture','SELECT WITH GRANT OPTION')
          AND has_table_privilege('cpi_pos118_smoke_grantee','cpi_pos118_smoke.admin_owned_fixture','SELECT')
          AND (SELECT relrowsecurity FROM pg_class WHERE oid='cpi_pos118_smoke.fixture'::regclass)
          AND EXISTS(SELECT 1 FROM pg_policy WHERE polrelid='cpi_pos118_smoke.fixture'::regclass AND polname='fixture_policy')
          AND EXISTS(SELECT 1 FROM pg_inherits WHERE inhparent='cpi_pos118_smoke.partition_fixture'::regclass AND inhrelid='cpi_pos118_smoke.partition_child'::regclass)
          AND to_regclass('cpi_pos118_smoke.fixture_view') IS NOT NULL
          AND (SELECT count(*)=2 FROM pg_event_trigger WHERE evtname IN ('cpi_pos118_smoke_ddl','cpi_pos118_smoke_drop'))
          AND (SELECT count(*)=10 FROM pg_extension WHERE extname IN ('btree_gist','http','pg_cron','pg_net','pg_stat_statements','pg_trgm','pgcrypto','plpgsql','supabase_vault','uuid-ossp'));
          ""","SYNTHETIC_RESTORE_VERIFY_FAILED").strip()
        require(proof==b"t","SYNTHETIC_RESTORE_PROOF_REJECTED")
        verify_synthetic_extension_profile(name)
        # A deliberately conflicting, entirely synthetic one-schema archive
        # must fail and produce the object kind and SQLSTATE. No live repeat.
        negative=docker_exec(name,["-u","postgres","pg_dump","-w","-U","supabase_admin",
            "--schema-only","--format=custom","--schema=cpi_pos118_smoke",
            "--no-publications","--no-subscriptions",DB],"SYNTHETIC_DIAGNOSTIC_ARCHIVE_FAILED",timeout=60)
        helper.validate_toc(docker_exec(name,["pg_restore","--list"],"ARCHIVE_TOC_READ_FAILED",negative).decode())
        try:
            restore_archive_once(name,negative,synthetic=True)
        except RestoreProcessError as exc:
            require(exc.category=="DUPLICATE_OBJECT" and exc.kind=="SCHEMA","SYNTHETIC_DIAGNOSTIC_TOC_REJECTED")
        else:
            raise RehearsalError("SYNTHETIC_DIAGNOSTIC_NATIVE_RESTORE_UNEXPECTED_PASS")
        try:
            replay_restore_sql(name,render_restore_sql(name,negative))
        except RestoreProcessError as exc:
            require(exc.sqlstate=="42P06","SYNTHETIC_DIAGNOSTIC_SQLSTATE_REJECTED")
        else:
            raise RehearsalError("SYNTHETIC_DIAGNOSTIC_REPLAY_UNEXPECTED_PASS")
        print("POS118_SECRET_FREE_RESTORE_DIAGNOSTIC_NEGATIVE_PASS",flush=True)
    print("POS118_SECRET_FREE_FULL_RESTORE_SMOKE_PASS",flush=True)

def main():
    p=argparse.ArgumentParser(description=__doc__)
    p.add_argument("--capture-local",action="store_true",help="trusted Windows owner-only read-only capture, no upload")
    p.add_argument("--upload-protected",action="store_true",help="trusted Windows upload to existing protected environment; approved main only")
    p.add_argument("--protected-export",action="store_true",help="protected main workflow only, no DB connection")
    p.add_argument("--bundle",type=Path,help="fresh owner-local private schema-only bundle; never upload")
    p.add_argument("--cloud-local-bundle",type=Path,help="protected main runner private temporary bundle only; never upload")
    p.add_argument("--sha256",help="independently recorded SHA256 printed by trusted exporter")
    p.add_argument("--selftest",action="store_true",help="source-only validation; no Docker/DB")
    p.add_argument("--pins",action="store_true",help="check all exact Git commits (must have been fetched)")
    p.add_argument("--synthetic-restore-smoke",action="store_true",help="CI-only fixed isolated schema restore fixture, no credentials")
    a=p.parse_args()
    if a.synthetic_restore_smoke:
        require(not any([a.capture_local,a.upload_protected,a.protected_export,a.bundle,a.cloud_local_bundle,a.sha256,a.selftest,a.pins]),"SYNTHETIC_SOURCE_CONFLICT")
        synthetic_restore_smoke();return
    if a.selftest:
        selftest();return
    file_source = a.bundle is not None or a.cloud_local_bundle is not None
    require(sum([a.capture_local,a.upload_protected,a.protected_export,a.bundle is not None,a.cloud_local_bundle is not None])==1 and (file_source==(a.sha256 is not None)),"SELECT_EXACTLY_ONE_SCHEMA_SOURCE")
    if a.upload_protected:
        upload_windows_protected();return
    if a.protected_export:
        require_protected_export()
    if a.cloud_local_bundle is not None:
        require_protected_cloud_local()
    m=gitfile(MID_COMMIT,MID_PATH,MID_HASH)
    e=gitfile(EXP_COMMIT,EXP_PATH,EXP_HASH)
    p2=gitfile(EXP_COMMIT,P2_PATH,P2_HASH)
    _,current=correction_sources(m,e,p2)
    edit=gitfile(EDIT_COMMIT,EDIT_PATH,EDIT_HASH)
    edit_baseline,edit_source=expense_edit_sources(e,edit)
    helper=load_helper()
    require_local_docker()
    if a.capture_local:
        archive,roles=capture_local_windows(helper)
    elif a.protected_export:
        archive,roles=read_protected_export(helper)
    elif a.cloud_local_bundle is not None:
        archive,roles=read_cloud_local_bundle(helper,a.cloud_local_bundle,a.sha256)
    else:
        require(a.bundle.is_file() and a.bundle.stat().st_size<=helper.MAX,"BUNDLE_SIZE_OR_PATH_INVALID")
        archive,roles=helper.unpack(a.bundle.read_bytes(),a.sha256,dt.datetime.now(dt.timezone.utc))
    validate_role_names(roles)
    with disconnected_container() as name:
        def sql(data,code):
            return local_sql(name,data,code)
        def snapshot():
            # Snapshot includes owner and ACL changes, using only the verified local admin.
            data=docker_exec(name,["-u","postgres","pg_dump","-w","-U","supabase_admin","--schema-only","--no-comments",DB],"SNAPSHOT_FAILED")
            return b"\n".join(x for x in data.splitlines() if not x.startswith((b"\\restrict ",b"\\unrestrict ")))
        restore_local_schema(name,archive,roles,helper)
        # A fresh live-derived schema must already contain the reviewed baseline.
        # Never replay either installed migration on this archive, even locally.
        before=snapshot()
        def verify():
            result=sql(b"""SELECT
                to_regclass('public.pos118_shift_expenses') IS NOT NULL AND
                to_regclass('public.pos118_receipt_setting') IS NOT NULL AND
                to_regclass('public.pos118_receipt_decisions') IS NOT NULL AND
                EXISTS(SELECT 1 FROM pg_trigger WHERE tgname='trg_shifts_close_guard') AND
                EXISTS(SELECT 1 FROM pg_trigger WHERE tgname='a0_pos118_midnight_orders_fence') AND
                EXISTS(SELECT 1 FROM pg_trigger WHERE tgname='a9_pos118_expense_close_snapshot') AND
                (SELECT count(*)=3 FROM pg_class WHERE oid IN (
                    to_regclass('public.pos118_shift_expenses'),to_regclass('public.pos118_receipt_setting'),
                    to_regclass('public.pos118_receipt_decisions')) AND relrowsecurity) AND
                (SELECT count(*)=2 FROM pg_trigger WHERE tgname IN ('pos118_paid_receipt_tender','pos118_paid_receipt_order')
                   AND tgfoid=to_regprocedure('app.pos118_record_paid_receipt_decision_v1()')
                   AND tgdeferrable AND tginitdeferred AND tgenabled<>'D') AND
                NOT has_function_privilege('anon','app.pos118_record_paid_receipt_decision_v1()','execute') AND
                NOT has_function_privilege('authenticated','app.pos118_record_paid_receipt_decision_v1()','execute') AND
                NOT has_function_privilege('service_role','app.pos118_record_paid_receipt_decision_v1()','execute') AND
                EXISTS(SELECT 1 FROM pg_proc WHERE oid=to_regprocedure('app.pos118_record_paid_receipt_decision_v1()') AND prosecdef) AND
                NOT has_function_privilege('anon','public.pos118_shift_expenses_v1(uuid,uuid,text,uuid,text,numeric,numeric,text)','execute') AND
                NOT has_function_privilege('authenticated','public.pos118_receipt_decision_v1(uuid,uuid,text,numeric,numeric)','execute') AND
                NOT has_function_privilege('service_role','app.pos118_midnight_shift_candidate_v1()','execute') AND
                NOT has_function_privilege('anon','public.pos118_edit_sales_record_tx_v1(uuid,uuid,uuid,uuid,text,text,text)','execute') AND
                NOT has_function_privilege('authenticated','public.pos118_edit_sales_record_tx_v1(uuid,uuid,uuid,uuid,text,text,text)','execute') AND
                has_function_privilege('service_role','public.pos118_edit_sales_record_tx_v1(uuid,uuid,uuid,uuid,text,text,text)','execute') AND
                EXISTS(SELECT 1 FROM pg_proc WHERE oid=to_regprocedure('public.pos118_edit_sales_record_tx_v1(uuid,uuid,uuid,uuid,text,text,text)') AND NOT prosecdef) AND
                has_function_privilege('service_role','public.pos118_receipt_mode_v1(uuid,text)','execute') AND
                NOT has_table_privilege('authenticated','public.pos118_receipt_decisions','select');
            ""","INSTALLED_ACL_CHECK_FAILED").strip()
            require(result==b"t","INSTALLED_ACL_OR_TRIGGER_CHECK_FAILED")
        def verify_baseline():
            verify()
            verify_correction_sources(sql,current)
            verify_expense_edit_sources(sql,edit_baseline)
        verify_baseline()
        require(sql(b"SELECT to_regprocedure('"+EDIT_SIGNATURE+b"') IS NULL;","EDIT_ABSENCE_PROBE_FAILED").strip()==b"t","EDIT_ALREADY_INSTALLED")
        print("POS118_EDIT_INSTALLED_BASELINE_EXACT_PASS",flush=True)
        sql(b"BEGIN;\n"+body(edit)+b"ROLLBACK;\n","EDIT_ATOMIC_ROLLBACK_FAILED")
        require(snapshot()==before,"EDIT_ATOMIC_ROLLBACK_DRIFT")
        print("POS118_EDIT_ATOMIC_ROLLBACK_PASS",flush=True)
        sql(edit,"EDIT_INSTALL_FAILED")
        verify_baseline()
        verify_expense_edit_installed(sql,edit_source)
        corrected=snapshot()
        require(corrected!=before,"EDIT_SCHEMA_NOT_CHANGED")
        # Drop ONLY the newly rehearsed additive function inside the isolated clone.
        # Full schema/owner/ACL equality proves the existing baseline never changed.
        sql(b"BEGIN;\nDROP FUNCTION "+EDIT_SIGNATURE+b";\nCOMMIT;\n","EDIT_REMOVE_LOCAL_FAILED")
        verify_baseline()
        require(snapshot()==before,"EDIT_UNEXPECTED_SCHEMA_OR_ACL_DRIFT")
        sql(edit,"EDIT_REINSTALL_FAILED")
        verify_baseline()
        verify_expense_edit_installed(sql,edit_source)
        require(snapshot()==corrected,"EDIT_REINSTALL_DRIFT")
        print("POS118_EDIT_ONLY_ONE_FUNCTION_ADDED_PASS",flush=True)
    print("POS118_FULL_SCHEMA_REHEARSAL_PASS",flush=True)
if __name__=="__main__":
    try:
        main()
    except RehearsalError as exc:
        print(str(exc),file=sys.stderr)
        raise SystemExit(1) from None
    except (Exception,KeyboardInterrupt):
        raise SystemExit("POS118_REHEARSAL_INPUT_OR_RUNTIME_FAILED") from None
