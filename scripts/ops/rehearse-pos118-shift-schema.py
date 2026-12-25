#!/usr/bin/env python3
"""Owner-local schema-only rehearsal for POS118 #862 + #867. Never applies to Primary."""
import argparse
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

ROOT = Path(__file__).resolve().parents[2]
IMAGE = "supabase/postgres:17.6.1.121@sha256:69e57a409628a809e3778a4d176eb97e32d7c961131ac025b77ad094c0b2d49e"
MID_COMMIT = "be524c897327123d8d4e6de4d7baee0e8608ed9b"
MID_PATH = "supabase/migrations/20261225035630_pos118_midnight_shift_worker_v1.sql"
MID_HASH = "6cf018ed40ab386a3b5ce34e698dcea3cdaa12596f06ee800babf2da20deeeb9"
EXP_COMMIT = "7ff1f3a349d7e7b06f75dcacaaf66489daf9150d"
EXP_PATH = "docs/sql/drafts/20261225_pos118_shift_expenses_receipt_mode.sql"
EXP_HASH = "522173d7d0d9d5d210dea50c2666e112d3a0f3a0040611a940b004a79482751b"
RB_PATH = "docs/sql/drafts/pos118_shift_features_pre_activation_rollback.sql"
RB_HASH = "08733a9d175c752d65b83ef5375560518a3d7463644d342723f688bc66b54722"
HELPER_PATH = "scripts/qa/pos118-private-schema-bundle.py"
HELPER_HASH = "06a64f2ddf2159622b6006be2bc0629810f38f81f45e4e469b87047d9300b50d"
WIN_EXPORT_PATH = "scripts/ops/prepare-pos118-private-schema-export-windows.py"
WIN_EXPORT_HASH = "91eb71c7b258905008212f17720fe2c9a9683eb6744f6cb36bc2bd22ef4208e9"
DB = "cpi_pos118_shift_rehearsal"

class RehearsalError(RuntimeError):
    pass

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

def run(args, code, data=None, timeout=120, cwd=ROOT):
    try:
        p = subprocess.run(args, input=data, stdout=subprocess.PIPE, stderr=subprocess.PIPE,
                           cwd=cwd, env=local_env(), timeout=timeout, check=False)
    except (OSError, subprocess.TimeoutExpired):
        raise RehearsalError(code) from None
    require(p.returncode == 0, code)
    return p.stdout

def gitfile(commit, path, digest):
    return checked(run(["git","show",commit+":"+path],"PINNED_SOURCE_UNAVAILABLE"),digest,"PINNED_SOURCE_HASH_MISMATCH")

def load_helper():
    path = ROOT / HELPER_PATH
    return load_pinned_python(path,HELPER_HASH,"BUNDLE_HELPER_HASH_MISMATCH","trusted_bundle_helper")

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
    for bad in (b"BEGIN;\nSELECT 1;\n",b"BEGIN;\nCOMMIT;\nSELECT 1;\n",b"BEGIN;\nCOMMIT;\nBEGIN;\nCOMMIT;\n"):
        try: body(bad)
        except RehearsalError: pass
        else: raise RehearsalError("SELFTEST_UNSAFE_TRANSACTION")
    load_helper()
    checked_python_source(ROOT / WIN_EXPORT_PATH,WIN_EXPORT_HASH,"WINDOWS_EXPORTER_HASH_MISMATCH")
    print("POS118_REHEARSAL_SOURCE_VALIDATION_PASS")

def main():
    p=argparse.ArgumentParser(description=__doc__)
    p.add_argument("--capture-local",action="store_true",help="trusted Windows owner-only read-only capture, no upload")
    p.add_argument("--bundle",type=Path,help="fresh owner-local private schema-only bundle; never upload")
    p.add_argument("--sha256",help="independently recorded SHA256 printed by trusted exporter")
    p.add_argument("--selftest",action="store_true",help="source-only validation; no Docker/DB")
    p.add_argument("--pins",action="store_true",help="check both exact Git commits (must have been fetched)")
    a=p.parse_args()
    if a.selftest:
        selftest();return
    require((a.capture_local and a.bundle is None and a.sha256 is None) or (not a.capture_local and a.bundle is not None and a.sha256 is not None),"SELECT_EXACTLY_ONE_SCHEMA_SOURCE")
    m=gitfile(MID_COMMIT,MID_PATH,MID_HASH)
    e=gitfile(EXP_COMMIT,EXP_PATH,EXP_HASH)
    rollback=gitfile(EXP_COMMIT,RB_PATH,RB_HASH)
    helper=load_helper()
    # No remote Docker or TCP context. No ports, host mounts or external network.
    host=run(["docker","context","inspect","--format","{{.Endpoints.docker.Host}}"],"LOCAL_DOCKER_REQUIRED").decode().strip()
    require(host.startswith("unix://") or host.startswith("npipe://"),"REMOTE_DOCKER_REJECTED")
    # Resolve/pre-pull pinned image before asking for owner-local DB credentials.
    run(["docker","image","inspect",IMAGE],"PINNED_DOCKER_IMAGE_REQUIRED",timeout=20)
    if a.capture_local:
        archive,roles=capture_local_windows(helper)
    else:
        require(a.bundle.is_file() and a.bundle.stat().st_size<=helper.MAX,"BUNDLE_SIZE_OR_PATH_INVALID")
        archive,roles=helper.unpack(a.bundle.read_bytes(),a.sha256,dt.datetime.now(dt.timezone.utc))
    require(all(re.fullmatch(r"[A-Za-z_][A-Za-z_0-9]{0,62}",r) for r in roles),"ROLE_NAME_REJECTED")
    name="cpi-pos118-rehearsal-"+secrets.token_hex(8)
    created=False
    def docker(args,code,data=None,timeout=120):
        return run(["docker","exec","-i",name]+args,code,data,timeout)
    def sql(data,code):
        return docker(["psql","-X","-qAt","-v","ON_ERROR_STOP=1","-U","postgres","-d",DB],code,data)
    def snapshot():
        data=docker(["pg_dump","-U","postgres","--schema-only","--no-owner","--no-comments",DB],"SNAPSHOT_FAILED")
        return b"\n".join(x for x in data.splitlines() if not x.startswith((b"\\restrict ",b"\\unrestrict ")))
    try:
        run(["docker","run","--rm","-d","--network","none","--name",name,
             "-e","POSTGRES_PASSWORD=synthetic-test-only",IMAGE],"DISCONNECTED_CONTAINER_START_FAILED",timeout=600)
        created=True
        import time
        engine_ready=False
        for _ in range(120):
            try:
                docker(["pg_isready","-h","127.0.0.1","-U","postgres"],"WAIT_DB",timeout=5)
                time.sleep(2)
                docker(["pg_isready","-h","127.0.0.1","-U","postgres"],"WAIT_DB",timeout=5)
                engine_ready=True;break
            except RehearsalError:
                time.sleep(1)
        require(engine_ready,"DISCONNECTED_DB_NOT_READY")
        require(run(["docker","inspect","--format","{{.HostConfig.NetworkMode}}",name],"NETWORK_CHECK_FAILED").strip()==b"none","NETWORK_NOT_ISOLATED")
        docker(["createdb","-U","postgres","-T","template0",DB],"CREATE_LOCAL_DB_FAILED")
        toc=docker(["pg_restore","--list"],"ARCHIVE_TOC_READ_FAILED",archive).decode()
        helper.validate_toc(toc)
        role_sql="".join(f"""DO $role$ BEGIN IF NOT EXISTS (SELECT 1 FROM pg_roles WHERE rolname='{v}') THEN CREATE ROLE "{v}" NOLOGIN; END IF; END $role$;\n""" for v in roles).encode()
        sql(role_sql,"LOCAL_ROLE_RESTORE_FAILED")
        docker(["pg_restore","-U","postgres","--exit-on-error","--schema-only","--no-owner",
                "--no-publications","--no-subscriptions","-d",DB],"FULL_SCHEMA_RESTORE_FAILED",archive,timeout=300)
        print("POS118_FULL_SCHEMA_ONLY_RESTORE_PASS",flush=True)
        before=snapshot()
        sql(b"BEGIN;\n"+body(m)+body(e)+b"ROLLBACK;\n","COMBINED_ATOMIC_ROLLBACK_FAILED")
        require(snapshot()==before,"COMBINED_ATOMIC_ROLLBACK_DRIFT")
        print("POS118_COMBINED_ATOMIC_ROLLBACK_PASS",flush=True)
        sql(m,"MIDNIGHT_WRITER_FENCE_INSTALL_FAILED")
        after_mid=snapshot()
        sql(e,"EXPENSE_RECEIPT_INSTALL_FAILED")
        def verify():
            result=sql(b"""SELECT
                to_regclass('public.pos118_shift_expenses') IS NOT NULL AND
                to_regclass('public.pos118_receipt_setting') IS NOT NULL AND
                to_regclass('public.pos118_receipt_decisions') IS NOT NULL AND
                EXISTS(SELECT 1 FROM pg_trigger WHERE tgname='trg_shifts_close_guard') AND
                EXISTS(SELECT 1 FROM pg_trigger WHERE tgname='a0_pos118_midnight_orders_fence') AND
                EXISTS(SELECT 1 FROM pg_trigger WHERE tgname='a9_pos118_expense_close_snapshot') AND
                EXISTS(SELECT 1 FROM pg_trigger WHERE tgname='pos118_paid_receipt_tender') AND
                NOT has_function_privilege('anon','public.pos118_shift_expenses_v1(uuid,uuid,text,uuid,text,numeric,numeric,text)','execute') AND
                NOT has_function_privilege('authenticated','public.pos118_receipt_decision_v1(uuid,uuid,text,numeric,numeric)','execute') AND
                NOT has_function_privilege('service_role','app.pos118_midnight_shift_candidate_v1()','execute') AND
                has_function_privilege('service_role','public.pos118_receipt_mode_v1(uuid,text)','execute') AND
                NOT has_table_privilege('authenticated','public.pos118_receipt_decisions','select');
            ""","INSTALLED_ACL_CHECK_FAILED").strip()
            require(result==b"t","INSTALLED_ACL_OR_TRIGGER_CHECK_FAILED")
        verify()
        sql(rollback,"PRE_ACTIVATION_ROLLBACK_FAILED")
        require(snapshot()==after_mid,"PRE_ACTIVATION_ROLLBACK_DRIFT")
        print("POS118_EMPTY_INSTALL_ROLLBACK_PRESERVES_PRIOR_SCHEMA_PASS",flush=True)
        sql(e,"EXPENSE_RECEIPT_REINSTALL_FAILED")
        verify()
    finally:
        if created:
            run(["docker","rm","-f",name],"DISPOSABLE_CLEANUP_FAILED",timeout=30)
    print("POS118_FULL_SCHEMA_REHEARSAL_PASS",flush=True)
if __name__=="__main__":
    try:
        main()
    except RehearsalError as exc:
        print(str(exc),file=sys.stderr)
        raise SystemExit(1) from None
    except (Exception,KeyboardInterrupt):
        raise SystemExit("POS118_REHEARSAL_INPUT_OR_RUNTIME_FAILED") from None
