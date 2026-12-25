#!/usr/bin/env python3
"""Main-only protected cloud capture of schema definitions; never business data."""
import datetime as dt
import hashlib
import importlib.util
import json
import os
from pathlib import Path
import re
import subprocess
import sys
import tempfile
from urllib.parse import parse_qs, unquote, urlsplit

ROOT = Path(__file__).resolve().parents[2]
PROJECT = "deejlitaivfnsbwqdugy"
ROLE = "cli_login_supabase_read_only_user"
HOST = "aws-1-ap-south-1.pooler.supabase.com"
USER = ROLE + "." + PROJECT
PG = Path("/usr/lib/postgresql/17/bin")
RUNNER = ROOT / "scripts/ops/rehearse-pos118-shift-schema.py"
HELPER = ROOT / "scripts/qa/pos118-private-schema-bundle.py"
RUNNER_HASH = "67595ba948002ce0fe87b1534b218b58ac7241d01fd64fafe3d6e4e428b5c8fb"
HELPER_HASH = "06a64f2ddf2159622b6006be2bc0629810f38f81f45e4e469b87047d9300b50d"

class GateError(RuntimeError):
    pass

def require(ok, code):
    if not ok:
        raise GateError(code)

def password_from_uri(raw):
    try:
        require(isinstance(raw, str) and 0 < len(raw) < 4096 and
                not any(ord(c) <= 32 or ord(c) == 127 for c in raw), "CLOUD_URI_REJECTED")
        p = urlsplit(raw)
        require(p.scheme in ("postgres", "postgresql") and p.hostname == HOST and p.port == 5432
                and p.path == "/postgres" and not p.fragment and p.username == USER
                and p.password is not None and p.netloc.endswith("@" + HOST + ":5432"),
                "CLOUD_URI_TARGET_OR_ROLE_REJECTED")
        q = parse_qs(p.query, keep_blank_values=True, strict_parsing=True)
        require(q in ({"sslmode": ["verify-full"]},
                      {"sslmode": ["verify-full"], "sslrootcert": ["system"]}),
                "CLOUD_URI_TLS_REJECTED")
        require("@" not in p.password and not re.search(r"%(?![0-9a-fA-F]{2})", p.password),
                "CLOUD_URI_PASSWORD_ENCODING_REJECTED")
        pw = unquote(p.password, errors="strict")
        require(16 <= len(pw) <= 256 and not any(ord(c) <= 32 or ord(c) == 127 for c in pw),
                "CLOUD_URI_PASSWORD_REJECTED")
        return pw
    except GateError:
        raise
    except Exception:
        raise GateError("CLOUD_URI_REJECTED") from None

def clean_env():
    return {k: v for k, v in os.environ.items()
            if k in ("PATH", "HOME", "TMPDIR", "LANG", "GITHUB_ACTIONS", "GITHUB_REF",
                     "GITHUB_REPOSITORY", "GITHUB_EVENT_NAME")}

def run(args, code, *, env, timeout=35):
    try:
        p = subprocess.run([str(x) for x in args], env=env, stdin=subprocess.DEVNULL,
                           stdout=subprocess.PIPE, stderr=subprocess.DEVNULL,
                           timeout=timeout, cwd=ROOT, check=False)
        require(p.returncode == 0, code)
        return p.stdout
    except (OSError, subprocess.TimeoutExpired):
        raise GateError(code) from None

def check_main():
    require(os.environ.get("GITHUB_ACTIONS") == "true"
            and os.environ.get("GITHUB_REF") == "refs/heads/main"
            and os.environ.get("GITHUB_REPOSITORY") == "sstdevelopaminno/CpIPOS"
            and os.environ.get("GITHUB_EVENT_NAME") == "workflow_dispatch"
            and os.environ.get("CPI_SCHEMA_PREFLIGHT_ENABLED") == "true",
            "CLOUD_PROTECTED_MAIN_REQUIRED")
    require(not any(os.environ.get(k) for k in ("DATABASE_URL", "PGPASSWORD", "PGSERVICE",
                 "SUPABASE_ACCESS_TOKEN", "SUPABASE_DB_PASSWORD")), "CLOUD_UNAPPROVED_CREDENTIAL_REJECTED")
    require(not any(k.startswith("CPI_POS118_SCHEMA_EXPORT_") for k in os.environ),
            "CLOUD_PRIVATE_HANDOFF_NOT_ALLOWED")

def pinned(path, digest):
    require(hashlib.sha256(path.read_bytes()).hexdigest() == digest, "CLOUD_PIN_MISMATCH")

GUARD = """
current_user = 'cli_login_supabase_read_only_user'
AND session_user = current_user
AND current_setting('transaction_read_only') = 'on'
AND current_setting('default_transaction_read_only') = 'on'
AND EXISTS (
  SELECT 1 FROM pg_roles r WHERE r.rolname = current_user
    AND r.rolcanlogin AND NOT (r.rolsuper OR r.rolcreaterole OR r.rolcreatedb
             OR r.rolreplication OR r.rolbypassrls)
    AND r.rolvaliduntil > clock_timestamp()
    AND r.rolvaliduntil <= clock_timestamp() + interval '2 hours'
)
AND NOT EXISTS (
  SELECT 1 FROM pg_roles r WHERE r.rolname IN
      ('postgres','supabase_admin','supabase_privileged_role','service_role',
       'authenticator','pg_write_all_data','pg_execute_server_program',
       'pg_read_server_files','pg_write_server_files')
    AND pg_has_role(current_user,r.oid,'MEMBER')
)
"""

def capture(work, helper):
    # The only credential is the expiring official read-only role URI. Never
    # print it, write it to disk, pass it on argv, or use inherited PG options.
    raw = os.environ.pop("CPI_SCHEMA_DATABASE_URL", "")
    password = password_from_uri(raw)
    del raw
    env = clean_env()
    env.update(PGHOST=HOST, PGPORT="5432", PGUSER=USER, PGDATABASE="postgres",
               PGPASSWORD=password, PGSSLMODE="verify-full", PGSSLROOTCERT="system",
               PGCONNECT_TIMEOUT="10",
               PGOPTIONS="-c default_transaction_read_only=on -c statement_timeout=15000 -c lock_timeout=2000")
    del password
    archive_path = work / "schema.dump"
    try:
        def query(sql, code):
            return run([PG/"psql", "-XAtw", "-v", "ON_ERROR_STOP=1", "-c", sql],
                       code, env=env).strip()
        version = query("SELECT current_setting('server_version_num') WHERE " + GUARD,
                        "CLOUD_READONLY_AUTH_FAILED")
        require(re.fullmatch(rb"17[0-9]{4}", version), "CLOUD_ROLE_OR_EXPIRY_REJECTED")
        safe = query("SELECT CASE WHEN " + GUARD + """
            AND NOT EXISTS(SELECT 1 FROM pg_foreign_server)
            AND NOT EXISTS(SELECT 1 FROM pg_subscription) THEN 1 ELSE 0 END
            """, "CLOUD_EXTERNAL_METADATA_UNVERIFIABLE")
        require(safe == b"1", "CLOUD_EXTERNAL_METADATA_PRESENT")
        roles = json.loads(query("SELECT coalesce(json_agg(rolname ORDER BY rolname),'[]'::json)"
                                 " FROM pg_roles WHERE left(rolname,3)<>'pg_' AND rolname<>'postgres'"
                                 " HAVING " + GUARD, "CLOUD_ROLE_NAMES_FAILED"))
        run([PG/"pg_dump", "-w", "--schema-only", "--format=custom", "--no-publications",
             "--no-subscriptions", "--lock-wait-timeout=2s", "--file="+str(archive_path)],
            "CLOUD_SCHEMA_ONLY_CAPTURE_FAILED", env=env, timeout=90)
    finally:
        env.pop("PGPASSWORD", None)
    require(0 < archive_path.stat().st_size <= helper.MAX, "CLOUD_ARCHIVE_SIZE_REJECTED")
    toc = run([PG/"pg_restore", "--list", archive_path], "CLOUD_TOC_READ_FAILED", env=clean_env())
    helper.validate_toc(toc.decode("utf-8"))
    raw_bundle = helper.make_bundle(archive_path.read_bytes(), roles, int(version),
                                    dt.datetime.now(dt.timezone.utc))
    digest = hashlib.sha256(raw_bundle).hexdigest()
    helper.unpack(raw_bundle, digest, dt.datetime.now(dt.timezone.utc))
    bundle = work/"bundle.json"
    bundle.write_bytes(raw_bundle)
    archive_path.unlink()
    print("POS118_CLOUD_READONLY_SCHEMA_CAPTURE_PASS", flush=True)
    return bundle, digest

def selftest():
    sample = f"postgresql://{USER}:synthetic%40secret1234567890@{HOST}:5432/postgres?sslmode=verify-full&sslrootcert=system"
    require(password_from_uri(sample) == "synthetic@secret1234567890", "SELFTEST_PASSWORD_PARSE")
    rejects = [
        sample.replace(USER,"postgres."+PROJECT), sample.replace(HOST,"example.invalid"),
        sample.replace(":5432",":6543"), sample.replace("verify-full","require"),
        sample.replace("/postgres?", "/other?"), sample+"&options=-cfoo",
        sample+"#frag", sample.replace("%40","%QQ"), sample.replace("%40","@"),
        "", sample.replace("cli_login_supabase_read_only_user","cli_login_postgres"),
        sample.replace("synthetic%40secret1234567890","short"),
    ]
    for bad in rejects:
        try:
            password_from_uri(bad)
        except GateError:
            continue
        raise GateError("CLOUD_URI_NEGATIVE_SELFTEST_FAILED")
    print("POS118_CLOUD_URI_SELFTEST_PASS", flush=True)

def main():
    if sys.argv[1:] == ["--selftest"]:
        selftest()
        return
    require(not sys.argv[1:], "CLOUD_INVALID_ARGUMENTS")
    check_main()
    pinned(RUNNER, RUNNER_HASH)
    pinned(HELPER, HELPER_HASH)
    require(all((PG/n).is_file() for n in ("psql","pg_dump","pg_restore")),
            "CLOUD_PG17_CLIENT_REQUIRED")
    # No credential is supplied to the previously reviewed isolation runner.
    spec = importlib.util.spec_from_file_location("trusted_helper", HELPER)
    helper = importlib.util.module_from_spec(spec)
    spec.loader.exec_module(helper)
    os.umask(0o077)
    with tempfile.TemporaryDirectory(prefix="cpi-pos118-cloud-") as folder:
        bundle, digest = capture(Path(folder), helper)
        try:
            p = subprocess.run([sys.executable, "-B", str(RUNNER), "--bundle", str(bundle),
                                "--sha256", digest], env=clean_env(), cwd=ROOT,
                               stdin=subprocess.DEVNULL, timeout=780, check=False)
            require(p.returncode == 0, "CLOUD_ISOLATED_REHEARSAL_FAILED")
        except (OSError, subprocess.TimeoutExpired):
            raise GateError("CLOUD_ISOLATED_REHEARSAL_FAILED") from None

if __name__ == "__main__":
    try:
        main()
    except GateError as exc:
        print(str(exc), file=sys.stderr)
        raise SystemExit(1) from None
    except (Exception, KeyboardInterrupt):
        raise SystemExit("CLOUD_REHEARSAL_INPUT_OR_RUNTIME_FAILED") from None
