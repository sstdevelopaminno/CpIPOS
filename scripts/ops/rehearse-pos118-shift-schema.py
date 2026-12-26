#!/usr/bin/env python3
"""Owner-local schema-only rehearsal for POS118 #862 + #867. Never applies to Primary."""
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
# Only the protected runner's private in-process handoff uses these bounds.
# The secret-shard transport and its 1.28 MB limit remain unchanged.
CLOUD_LOCAL_ARCHIVE_MAX = 11 * 1024 * 1024
CLOUD_LOCAL_BUNDLE_MAX = 16 * 1024 * 1024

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
    cwd=ROOT
    if os.environ.get("GITHUB_ACTIONS")=="true":
        reference={MID_COMMIT:".pos118-reference-862",EXP_COMMIT:".pos118-reference-867"}.get(commit)
        require(reference is not None,"UNKNOWN_REFERENCE")
        cwd=ROOT/reference
        require(run(["git","rev-parse","HEAD"],"REFERENCE_CHECKOUT_MISSING",cwd=cwd).decode().strip()==commit,"REFERENCE_CHECKOUT_MISMATCH")
    return checked(run(["git","show",commit+":"+path],"PINNED_SOURCE_UNAVAILABLE",cwd=cwd),digest,"PINNED_SOURCE_HASH_MISMATCH")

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
    for bad in (b"BEGIN;\nSELECT 1;\n",b"BEGIN;\nCOMMIT;\nSELECT 1;\n",b"BEGIN;\nCOMMIT;\nBEGIN;\nCOMMIT;\n"):
        try: body(bad)
        except RehearsalError: pass
        else: raise RehearsalError("SELFTEST_UNSAFE_TRANSACTION")
    load_helper()
    if os.name == "posix":
        cloud_local_bundle_selftest()
    checked_python_source(ROOT / WIN_EXPORT_PATH,WIN_EXPORT_HASH,"WINDOWS_EXPORTER_HASH_MISMATCH")
    print("POS118_REHEARSAL_SOURCE_VALIDATION_PASS")

def main():
    p=argparse.ArgumentParser(description=__doc__)
    p.add_argument("--capture-local",action="store_true",help="trusted Windows owner-only read-only capture, no upload")
    p.add_argument("--upload-protected",action="store_true",help="trusted Windows upload to existing protected environment; approved main only")
    p.add_argument("--protected-export",action="store_true",help="protected main workflow only, no DB connection")
    p.add_argument("--bundle",type=Path,help="fresh owner-local private schema-only bundle; never upload")
    p.add_argument("--cloud-local-bundle",type=Path,help="protected main runner private temporary bundle only; never upload")
    p.add_argument("--sha256",help="independently recorded SHA256 printed by trusted exporter")
    p.add_argument("--selftest",action="store_true",help="source-only validation; no Docker/DB")
    p.add_argument("--pins",action="store_true",help="check both exact Git commits (must have been fetched)")
    a=p.parse_args()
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
    rollback=gitfile(EXP_COMMIT,RB_PATH,RB_HASH)
    helper=load_helper()
    # No remote Docker or TCP context. No ports, host mounts or external network.
    host=run(["docker","context","inspect","--format","{{.Endpoints.docker.Host}}"],"LOCAL_DOCKER_REQUIRED").decode().strip()
    require(host.startswith("unix://") or host.startswith("npipe://"),"REMOTE_DOCKER_REJECTED")
    # Resolve/pre-pull pinned image before asking for owner-local DB credentials.
    run(["docker","image","inspect",IMAGE],"PINNED_DOCKER_IMAGE_REQUIRED",timeout=20)
    if a.capture_local:
        archive,roles=capture_local_windows(helper)
    elif a.protected_export:
        archive,roles=read_protected_export(helper)
    elif a.cloud_local_bundle is not None:
        archive,roles=read_cloud_local_bundle(helper,a.cloud_local_bundle,a.sha256)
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
