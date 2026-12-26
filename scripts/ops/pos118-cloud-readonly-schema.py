#!/usr/bin/env python3
"""Main-only protected cloud capture of schema definitions; never business data."""
import datetime as dt
import hashlib
import importlib.util
import json
import os
from pathlib import Path
import re
import socket
import ssl
import struct
import subprocess
import sys
import tempfile
import time
from urllib.parse import parse_qs, unquote, urlsplit
import urllib.request

ROOT = Path(__file__).resolve().parents[2]
PROJECT = "deejlitaivfnsbwqdugy"
ROLE = "cli_login_supabase_read_only_user"
READONLY_ROLE = "supabase_read_only_user"
HOST = "aws-1-ap-south-1.pooler.supabase.com"
CA_URL = "https://supabase-downloads.s3-ap-southeast-1.amazonaws.com/prod/ssl/prod-ca-2021.crt"
CA_SHA256 = "700723581420dd1ac98fd7e9ac529f0ef210eadcaf87fc868a3ad7d114c2f3b7"
USER = ROLE + "." + PROJECT
PG = Path("/usr/lib/postgresql/17/bin")
# One bounded schema-only dump; leave headroom within the native five-minute TTL.
SCHEMA_CAPTURE_TIMEOUT_SECONDS = 210
RUNNER = ROOT / "scripts/ops/rehearse-pos118-shift-schema.py"
HELPER = ROOT / "scripts/qa/pos118-private-schema-bundle.py"
RUNNER_HASH = "2a7ff92251f461330a8514b7eb0fe34df062a61caf76235db1c0bc6261e67cc4"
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

class NoRedirect(urllib.request.HTTPRedirectHandler):
    def redirect_request(self, *args, **kwargs):
        return None

def obtain_ca(work):
    # Same pinned public CA used by the existing Windows exporter, but on
    # the disposable GitHub runner. No credentials in this HTTPS request.
    try:
        opener = urllib.request.build_opener(urllib.request.ProxyHandler({}),
            urllib.request.HTTPSHandler(context=ssl.create_default_context()), NoRedirect())
        with opener.open(urllib.request.Request(CA_URL, method="GET"), timeout=12) as response:
            require(response.status == 200 and response.geturl() == CA_URL, "CLOUD_CA_DOWNLOAD_FAILED")
            raw = response.read(4097)
        require(0 < len(raw) <= 4096 and hashlib.sha256(raw).hexdigest() == CA_SHA256,
                "CLOUD_CA_PIN_REJECTED")
        ca = work / "supabase-prod-ca-2021.crt"
        ca.write_bytes(raw)
        return ca
    except GateError:
        raise
    except Exception:
        raise GateError("CLOUD_CA_DOWNLOAD_FAILED") from None

def tls_probe(context):
    # PostgreSQL SSLRequest only. No startup packet, user, password,
    # authentication attempt, SQL or production data.
    with socket.create_connection((HOST, 5432), timeout=10) as sock:
        sock.settimeout(10)
        sock.sendall(struct.pack("!II", 8, 80877103))
        require(sock.recv(1) == b"S", "CLOUD_POOLER_TLS_REJECTED")
        with context.wrap_socket(sock, server_hostname=HOST):
            pass

def tls_preflight(work):
    ca = obtain_ca(work)
    try:
        tls_probe(ssl.create_default_context())
        print("POS118_POOLER_SYSTEM_CA_PASS", flush=True)
    except ssl.SSLCertVerificationError:
        print("POS118_POOLER_SYSTEM_CA_NOT_TRUSTED", flush=True)
    except (OSError, GateError):
        print("POS118_POOLER_SYSTEM_TLS_UNAVAILABLE", flush=True)
    try:
        tls_probe(ssl.create_default_context(cafile=str(ca)))
    except (OSError, GateError):
        raise GateError("CLOUD_PINNED_POOLER_TLS_FAILED") from None
    print("POS118_PINNED_SUPABASE_CA_TLS_PASS", flush=True)
    return ca

def diagnostic(stderr):
    # Never emit stderr, SQL, host details, credentials or user data.
    # Only fixed, non-sensitive categories for a failed libpq operation.
    message = stderr.lower()
    if any(s in message for s in (b"certificate verify failed", b"certificate", b"ssl error", b"tls error")):
        return "CLOUD_LIBPQ_TLS_FAILED"
    if any(s in message for s in (b"password authentication failed", b"authentication failed", b"tenant or user not found", b"role does not exist", b"no such user")):
        return "CLOUD_LIBPQ_AUTH_REJECTED"
    if any(s in message for s in (b"unsupported startup parameter", b"unrecognized configuration parameter", b"invalid connection option")):
        return "CLOUD_LIBPQ_STARTUP_OPTION_REJECTED"
    if any(s in message for s in (b"connection timed out", b"connection refused", b"network is unreachable", b"could not translate host name", b"timeout expired")):
        return "CLOUD_LIBPQ_NETWORK_FAILED"
    if any(s in message for s in (b"permission denied", b"read-only transaction")):
        return "CLOUD_LIBPQ_PERMISSION_REJECTED"
    return "CLOUD_LIBPQ_UNCLASSIFIED_FAILURE"

def run(args, code, *, env, timeout=35):
    # A newly issued password can briefly be rejected by Supavisor's cache.
    # At most one reconnect of the FIRST proof using the SAME credential.
    # No issuer, workflow, SQL-error, TLS-error or later capture retries.
    for attempt in range(2):
        try:
            p = subprocess.run([str(x) for x in args], env=env, stdin=subprocess.DEVNULL,
                               stdout=subprocess.PIPE, stderr=subprocess.PIPE,
                               timeout=timeout, cwd=ROOT, check=False)
        except subprocess.TimeoutExpired:
            if code == "CLOUD_SCHEMA_ONLY_CAPTURE_FAILED":
                print("CLOUD_SCHEMA_ONLY_CAPTURE_TIMEOUT", file=sys.stderr, flush=True)
            raise GateError(code) from None
        except OSError:
            if code == "CLOUD_SCHEMA_ONLY_CAPTURE_FAILED":
                print("CLOUD_SCHEMA_ONLY_CAPTURE_PROCESS_START_FAILED", file=sys.stderr, flush=True)
            raise GateError(code) from None
        if p.returncode == 0:
            return p.stdout
        category = diagnostic(p.stderr)
        if code in ("CLOUD_NATIVE_READONLY_SESSION_FAILED",
                    "CLOUD_EXTERNAL_METADATA_UNVERIFIABLE", "CLOUD_ROLE_NAMES_FAILED") or (
                    code.startswith("CLOUD_READONLY_AUTH") or code.startswith("CLOUD_SCHEMA_ONLY_CAPTURE")):
            print(category, file=sys.stderr, flush=True)
        if (attempt == 0 and code == "CLOUD_NATIVE_READONLY_SESSION_FAILED"
                and p.returncode == 2 and category == "CLOUD_LIBPQ_AUTH_REJECTED"
                and b"password authentication failed" in p.stderr.lower()):
            print("POS118_NATIVE_READONLY_POOLER_SINGLE_RECONNECT_WAIT", flush=True)
            time.sleep(20)
            continue
        raise GateError(code)
    raise GateError(code)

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

# The owner expressly approved the official NOINHERIT login's exact
# SET-only native read-only parent for schema-only READ ONLY processing.
IDENTITY_GUARD = """
session_user = 'cli_login_supabase_read_only_user'
AND current_user = 'supabase_read_only_user'
AND current_setting('transaction_read_only') = 'on'
AND current_setting('default_transaction_read_only') = 'on'
"""
ROLE_GUARD = """
EXISTS (
  SELECT 1 FROM pg_roles r WHERE r.rolname = session_user
    AND r.rolcanlogin AND NOT r.rolinherit
    AND NOT (r.rolsuper OR r.rolcreaterole OR r.rolcreatedb OR r.rolreplication OR r.rolbypassrls)
    AND r.rolvaliduntil > clock_timestamp()
    AND r.rolvaliduntil <= clock_timestamp() + interval '2 hours'
)
AND EXISTS (
  SELECT 1 FROM pg_roles r WHERE r.rolname = current_user
    AND r.rolinherit AND r.rolbypassrls
    AND NOT (r.rolsuper OR r.rolcreaterole OR r.rolcreatedb OR r.rolreplication)
)
AND EXISTS (
  SELECT 1 FROM pg_auth_members m
  JOIN pg_roles u ON u.oid=m.member JOIN pg_roles r ON r.oid=m.roleid
  WHERE u.rolname=session_user AND r.rolname=current_user
    AND m.set_option AND NOT m.inherit_option AND NOT m.admin_option
)
AND (SELECT count(*) FROM pg_auth_members m JOIN pg_roles u ON u.oid=m.member
     WHERE u.rolname=session_user)=1
AND pg_has_role(current_user,'pg_read_all_data','USAGE')
AND NOT EXISTS (
  SELECT 1 FROM pg_roles r WHERE
    (pg_has_role(session_user,r.oid,'MEMBER') OR pg_has_role(current_user,r.oid,'MEMBER'))
    AND r.rolname NOT IN ('cli_login_supabase_read_only_user','supabase_read_only_user',
      'pg_monitor','pg_read_all_data','pg_read_all_settings','pg_read_all_stats','pg_stat_scan_tables')
)
"""
# Owner-reviewed built-in cron/net extension grants are the only exceptions.
# No extension functions or data reads/writes; native pg_dump is schema-only.
GRANT_GUARD = """
NOT has_database_privilege(current_user,current_database(),'CREATE')
AND NOT EXISTS (SELECT 1 FROM pg_namespace n WHERE has_schema_privilege(current_user,n.oid,'CREATE'))
AND NOT EXISTS (
  SELECT 1 FROM pg_class c JOIN pg_namespace n ON n.oid=c.relnamespace
  WHERE c.relkind IN ('r','p','v','m','f')
    AND n.nspname NOT IN ('pg_catalog','information_schema')
    AND n.nspname NOT LIKE 'pg_toast%'
    AND (n.nspname,c.relname) NOT IN
      (('cron','job_run_details'),('net','_http_response'),('net','http_request_queue'))
    AND (has_table_privilege(current_user,c.oid,'INSERT,UPDATE,DELETE,TRUNCATE,TRIGGER')
      OR has_any_column_privilege(current_user,c.oid,'INSERT,UPDATE'))
)
AND NOT EXISTS (
  SELECT 1 FROM pg_class c JOIN pg_namespace n ON n.oid=c.relnamespace
  WHERE c.relkind='S' AND (n.nspname,c.relname) <> ('net','http_request_queue_id_seq')
      AND has_sequence_privilege(current_user,c.oid,'UPDATE,USAGE')
)
"""
GUARD = " AND ".join("("+x+")" for x in (IDENTITY_GUARD,ROLE_GUARD,GRANT_GUARD))
PROOF_SQL = ("SELECT CASE WHEN NOT ("+IDENTITY_GUARD+") THEN 'CLOUD_SESSION_IDENTITY_OR_READONLY_REJECTED' "
    "WHEN NOT ("+ROLE_GUARD+") THEN 'CLOUD_NATIVE_ROLE_MEMBERSHIP_OR_EXPIRY_REJECTED' "
    "WHEN NOT ("+GRANT_GUARD+") THEN 'CLOUD_UNEXPECTED_WRITE_GRANTS_REJECTED' ELSE 'PASS' END")
PROOF_CODES = (b"CLOUD_SESSION_IDENTITY_OR_READONLY_REJECTED",
               b"CLOUD_NATIVE_ROLE_MEMBERSHIP_OR_EXPIRY_REJECTED",
               b"CLOUD_UNEXPECTED_WRITE_GRANTS_REJECTED")

def readonly_query_args(sql):
    # Pooler may ignore startup PGOPTIONS. Establish explicit READ ONLY
    # session and transaction with the fixed role before any metadata read.
    return [PG/"psql","-XqAtw","-v","ON_ERROR_STOP=1",
            "-c","SET SESSION CHARACTERISTICS AS TRANSACTION READ ONLY",
            "-c","SET statement_timeout='15s'","-c","SET lock_timeout='2s'",
            "-c","SET ROLE "+READONLY_ROLE,"-c","SET search_path=pg_catalog",
            "-c","BEGIN READ ONLY","-c",sql,"-c","ROLLBACK"]

def schema_dump_args(archive_path):
    # PostgreSQL 17 pg_dump starts a REPEATABLE READ, READ ONLY transaction.
    # Exact role, schema-only and no external connection arguments.
    return [PG/"pg_dump","-w","--role="+READONLY_ROLE,"--schema-only",
            "--format=custom","--no-publications","--no-subscriptions",
            "--lock-wait-timeout=2s","--file="+str(archive_path)]

def capture(work, helper, local_bundle):
    # The only credential is the expiring official read-only role URI. Never
    # print it, write it to disk, pass it on argv, or use inherited PG options.
    raw = os.environ.pop("CPI_SCHEMA_DATABASE_URL", "")
    # Pin the official CA and re-verify the exact endpoint before handing
    # the expiring password to libpq. Never turn off hostname verification.
    ca = tls_preflight(work)
    password = password_from_uri(raw)
    del raw
    env = clean_env()
    env.update(PGHOST=HOST, PGPORT="5432", PGUSER=USER, PGDATABASE="postgres",
               PGPASSWORD=password, PGSSLMODE="verify-full", PGSSLROOTCERT=str(ca),
               PGGSSENCMODE="disable",
               PGCONNECT_TIMEOUT="10",
               PGOPTIONS="-c default_transaction_read_only=on -c statement_timeout=15000 -c lock_timeout=2000")
    del password
    archive_path = work / "schema.dump"
    try:
        def query(sql, code):
            return run(readonly_query_args(sql), code, env=env).strip()
        proof = query(PROOF_SQL, "CLOUD_NATIVE_READONLY_SESSION_FAILED")
        require(proof == b"PASS", proof.decode("ascii") if proof in PROOF_CODES else "CLOUD_NATIVE_ROLE_PROOF_REJECTED")
        print("POS118_NATIVE_EFFECTIVE_READONLY_ROLE_PASS", flush=True)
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
        run(schema_dump_args(archive_path), "CLOUD_SCHEMA_ONLY_CAPTURE_FAILED", env=env,
            timeout=SCHEMA_CAPTURE_TIMEOUT_SECONDS)
    finally:
        env.pop("PGPASSWORD", None)
    archive_size = archive_path.stat().st_size
    print("POS118_CLOUD_SCHEMA_ARCHIVE_BYTES=" + str(archive_size), flush=True)
    require(0 < archive_size <= local_bundle.CLOUD_LOCAL_ARCHIVE_MAX, "CLOUD_ARCHIVE_SIZE_REJECTED")
    toc = run([PG/"pg_restore", "--list", archive_path], "CLOUD_TOC_READ_FAILED", env=clean_env())
    helper.validate_toc(toc.decode("utf-8"))
    raw_bundle, digest = local_bundle.pack_cloud_local_bundle(
        helper, archive_path.read_bytes(), roles, int(version), dt.datetime.now(dt.timezone.utc))
    print("POS118_CLOUD_LOCAL_BUNDLE_BYTES=" + str(len(raw_bundle)), flush=True)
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
    require(diagnostic(b"certificate verify failed; synthetic") == "CLOUD_LIBPQ_TLS_FAILED",
            "SELFTEST_TLS_DIAGNOSTIC")
    require(diagnostic(b"unsupported startup parameter: options") == "CLOUD_LIBPQ_STARTUP_OPTION_REJECTED",
            "SELFTEST_OPTION_DIAGNOSTIC")
    require(diagnostic(b"password authentication failed for synthetic") == "CLOUD_LIBPQ_AUTH_REJECTED",
            "SELFTEST_AUTH_DIAGNOSTIC")
    require(diagnostic(b"other sensitive message") == "CLOUD_LIBPQ_UNCLASSIFIED_FAILURE",
            "SELFTEST_UNCLASSIFIED_DIAGNOSTIC")
    args = readonly_query_args("SELECT 1")
    require("SET ROLE "+READONLY_ROLE in args and "BEGIN READ ONLY" in args
            and "SET SESSION CHARACTERISTICS AS TRANSACTION READ ONLY" in args
            and args[-1] == "ROLLBACK", "SELFTEST_NATIVE_READONLY_ARGS")
    dump = schema_dump_args(Path("synthetic.dump"))
    require("--role="+READONLY_ROLE in dump and "--schema-only" in dump and
            "--no-subscriptions" in dump and "--no-publications" in dump and
            "--data-only" not in dump, "SELFTEST_SCHEMA_ONLY_ARGS")
    # Mock only subprocess/sleep: no credentials, network or live SQL.
    from contextlib import redirect_stdout, redirect_stderr
    from io import StringIO
    from unittest.mock import patch
    def reconnect_case(results, code, expected_calls, expected_success, expected_category):
        output, errors = StringIO(), StringIO()
        fake_env = {"PGPASSWORD": "synthetic-only-never-log"}
        with patch.object(subprocess, "run", side_effect=results) as execute, \
             patch.object(time, "sleep") as sleep, redirect_stdout(output), redirect_stderr(errors):
            try:
                result = run(readonly_query_args(PROOF_SQL), code, env=fake_env)
                require(expected_success and result == b"PASS", "SELFTEST_RECONNECT_RESULT")
            except GateError as exc:
                require(not expected_success and str(exc) == code, "SELFTEST_RECONNECT_FAILURE")
            require(execute.call_count == expected_calls, "SELFTEST_RECONNECT_COUNT")
            require(sleep.call_count == expected_calls - 1, "SELFTEST_RECONNECT_DELAY")
            if expected_calls == 2:
                sleep.assert_called_once_with(20)
                require(execute.call_args_list[0] == execute.call_args_list[1],
                        "SELFTEST_RECONNECT_SAME_ARGS")
        require(expected_category in errors.getvalue()
                and "synthetic-only-never-log" not in output.getvalue() + errors.getvalue(),
                "SELFTEST_RECONNECT_SANITIZED")
    auth = subprocess.CompletedProcess([], 2, b"", b"password authentication failed synthetic-only-never-log")
    success = subprocess.CompletedProcess([], 0, b"PASS", b"")
    sql_error = subprocess.CompletedProcess([], 1, b"", b"permission denied synthetic-only-never-log")
    tls_error = subprocess.CompletedProcess([], 2, b"", b"certificate verify failed synthetic-only-never-log")
    native = "CLOUD_NATIVE_READONLY_SESSION_FAILED"
    reconnect_case([auth, success], native, 2, True, "CLOUD_LIBPQ_AUTH_REJECTED")
    reconnect_case([auth, auth], native, 2, False, "CLOUD_LIBPQ_AUTH_REJECTED")
    reconnect_case([sql_error], native, 1, False, "CLOUD_LIBPQ_PERMISSION_REJECTED")
    reconnect_case([tls_error], native, 1, False, "CLOUD_LIBPQ_TLS_FAILED")
    reconnect_case([auth], "CLOUD_READONLY_AUTH_FAILED", 1, False, "CLOUD_LIBPQ_AUTH_REJECTED")
    print("POS118_NATIVE_POOLER_RECONNECT_SELFTEST_PASS", flush=True)
    # Secret-free regression: capture timeout/start failures each fail closed once.
    require(SCHEMA_CAPTURE_TIMEOUT_SECONDS == 210 and "--lock-wait-timeout=2s" in dump,
            "SELFTEST_SCHEMA_CAPTURE_BOUNDS")
    for failure, category in (
            (subprocess.TimeoutExpired(dump, SCHEMA_CAPTURE_TIMEOUT_SECONDS,
                                       output=b"synthetic-only-never-log",
                                       stderr=b"synthetic-only-never-log"),
             "CLOUD_SCHEMA_ONLY_CAPTURE_TIMEOUT"),
            (OSError("synthetic-only-never-log"),
             "CLOUD_SCHEMA_ONLY_CAPTURE_PROCESS_START_FAILED")):
        output, errors = StringIO(), StringIO()
        with patch.object(subprocess, "run", side_effect=failure) as execute, \
             patch.object(time, "sleep") as sleep, redirect_stdout(output), redirect_stderr(errors):
            try:
                run(dump, "CLOUD_SCHEMA_ONLY_CAPTURE_FAILED",
                    env={"PGPASSWORD": "synthetic-only-never-log"},
                    timeout=SCHEMA_CAPTURE_TIMEOUT_SECONDS)
                raise GateError("SELFTEST_CAPTURE_FAILURE_NOT_REJECTED")
            except GateError as exc:
                require(str(exc) == "CLOUD_SCHEMA_ONLY_CAPTURE_FAILED",
                        "SELFTEST_CAPTURE_FAILURE_CODE")
            require(execute.call_count == 1 and sleep.call_count == 0
                    and execute.call_args.kwargs["timeout"] == SCHEMA_CAPTURE_TIMEOUT_SECONDS,
                    "SELFTEST_SCHEMA_CAPTURE_SINGLE_BOUNDED_ATTEMPT")
        require(errors.getvalue().strip() == category
                and "synthetic-only-never-log" not in output.getvalue() + errors.getvalue(),
                "SELFTEST_SCHEMA_CAPTURE_SANITIZED")
    print("POS118_SCHEMA_CAPTURE_BOUNDS_SELFTEST_PASS", flush=True)
    pinned(RUNNER, RUNNER_HASH)
    print("POS118_CLOUD_URI_SELFTEST_PASS", flush=True)

def main():
    if sys.argv[1:] == ["--selftest"]:
        selftest()
        return
    if sys.argv[1:] == ["--tls-preflight"]:
        require(not any(os.environ.get(k) for k in ("CPI_SCHEMA_DATABASE_URL",
            "CPI_POS118_ONE_SHOT_ROLE_ISSUER","DATABASE_URL","PGPASSWORD",
            "SUPABASE_ACCESS_TOKEN","SUPABASE_DB_PASSWORD")), "CLOUD_TLS_PREFLIGHT_SECRET_REJECTED")
        os.umask(0o077)
        with tempfile.TemporaryDirectory(prefix="cpi-pos118-tls-") as folder:
            tls_preflight(Path(folder))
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
    # Pinned isolated runner owns the local-only limit and canonical bundle packing.
    local_spec = importlib.util.spec_from_file_location("trusted_local_bundle", RUNNER)
    local_bundle = importlib.util.module_from_spec(local_spec)
    local_spec.loader.exec_module(local_bundle)
    os.umask(0o077)
    with tempfile.TemporaryDirectory(prefix="cpi-pos118-cloud-") as folder:
        bundle, digest = capture(Path(folder), helper, local_bundle)
        isolated_env = clean_env()
        isolated_env["CPI_SCHEMA_PREFLIGHT_ENABLED"] = "true"
        try:
            p = subprocess.run([sys.executable, "-B", str(RUNNER), "--cloud-local-bundle", str(bundle),
                                "--sha256", digest], env=isolated_env, cwd=ROOT,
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
