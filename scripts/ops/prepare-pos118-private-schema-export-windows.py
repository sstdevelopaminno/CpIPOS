#!/usr/bin/env python3
"""Trusted Windows administrator only. Fixed Primary session pooler; schema only."""
import base64
import csv
import hashlib
import json
import os
from pathlib import Path
import re
import subprocess
import sys
import tempfile
import urllib.request
import urllib.error

PROJECT = "deejlitaivfnsbwqdugy"
HOST = "aws-1-ap-south-1.pooler.supabase.com"
USER = "postgres." + PROJECT
LOGIN_ENDPOINT = "https://api.supabase.com/v1/projects/" + PROJECT + "/cli/login-role"
TEMP_ROLE = re.compile(r"cli_login_[a-z0-9_]{1,40}")
HELPER_SHA256 = "06a64f2ddf2159622b6006be2bc0629810f38f81f45e4e469b87047d9300b50d"
CA_URL = "https://supabase-downloads.s3-ap-southeast-1.amazonaws.com/prod/ssl/prod-ca-2021.crt"
CA_SHA256 = "700723581420dd1ac98fd7e9ac529f0ef210eadcaf87fc868a3ad7d114c2f3b7"
CA_NAME = "supabase-prod-ca-2021.crt"
CA_MAX_BYTES = 4096
OS_ENV = {"SYSTEMROOT", "WINDIR", "SYSTEMDRIVE", "USERPROFILE", "APPDATA",
          "LOCALAPPDATA", "TEMP", "TMP", "COMSPEC", "PATHEXT"}
GUARD = ("current_database()='postgres' AND current_user='postgres' "
         "AND session_user='postgres' AND current_setting('transaction_read_only')='on' "
         "AND current_setting('default_transaction_read_only')='on' "
         "AND current_setting('statement_timeout')='15s' AND current_setting('lock_timeout')='2s'")


def require(condition, code):
    if not condition:
        raise RuntimeError(code)


def clean_env():
    return {k: v for k, v in os.environ.items() if k.upper() in OS_ENV}


def _tk_masked_input(title, prompt):
    # Import lazily so synthetic non-Windows tests never need a display. There
    # is deliberately no terminal fallback: secrets must stay in the masked
    # owner-local dialog and in this process only.
    root = None
    try:
        import tkinter as tk
        from tkinter import simpledialog
        root = tk.Tk()
        root.withdraw()
        root.attributes("-topmost", True)
        return simpledialog.askstring(title, prompt, show="*", parent=root)
    except Exception:
        raise RuntimeError("MASKED_INPUT_DIALOG_UNAVAILABLE") from None
    finally:
        if root is not None:
            try:
                root.destroy()
            except Exception:
                pass


def prompt_masked_secret(prompt, cancel_code, dialog=None):
    value = (dialog or _tk_masked_input)("CpiPOS POS-118 schema-only export", prompt)
    require(value is not None, cancel_code)
    return value


def validate_temp_token(token):
    require(isinstance(token, str), "TEMP_ROLE_TOKEN_TYPE_REJECTED")
    require(bool(token), "TEMP_ROLE_TOKEN_EMPTY")
    require(token.startswith("sbp_"), "TEMP_ROLE_TOKEN_PREFIX_REJECTED")
    require(12 <= len(token) <= 1024, "TEMP_ROLE_TOKEN_LENGTH_REJECTED")
    require(not any(ord(c) <= 32 or ord(c) == 127 for c in token),
            "TEMP_ROLE_TOKEN_CHARACTER_REJECTED")
    return token


def validate_database_password(password):
    require(isinstance(password, str), "DATABASE_PASSWORD_TYPE_REJECTED")
    require(bool(password), "EXISTING_DATABASE_PASSWORD_REQUIRED")
    require("\x00" not in password, "DATABASE_PASSWORD_CHARACTER_REJECTED")
    return password


def validate_temp_token_format(dialog=None):
    token = prompt_masked_secret(
        "Enter the project-scoped short-lived owner token. "
        "This local check makes no Supabase API request.",
        "TEMP_ROLE_TOKEN_INPUT_CANCELLED", dialog=dialog)
    try:
        validate_temp_token(token)
    finally:
        del token
    return "TEMP_ROLE_TOKEN_FORMAT_PASS"


class NoRedirect(urllib.request.HTTPRedirectHandler):
    def redirect_request(self, req, fp, code, msg, headers, newurl):
        return None


def obtain_supabase_ca(work, opener=None):
    # Fetch only the reviewed Supabase production CA. It is kept inside the
    # already-private temporary directory and never installed into Windows.
    request = urllib.request.Request(CA_URL, method="GET",
                                     headers={"Accept": "application/x-pem-file"})
    opener = opener or urllib.request.build_opener(urllib.request.ProxyHandler({}), NoRedirect())
    try:
        with opener.open(request, timeout=20) as response:
            require(response.geturl() == CA_URL and response.status == 200,
                    "SUPABASE_CA_DOWNLOAD_FAILED")
            raw = response.read(CA_MAX_BYTES + 1)
    except RuntimeError:
        raise
    except (OSError, ValueError, urllib.error.URLError):
        raise RuntimeError("SUPABASE_CA_DOWNLOAD_FAILED") from None
    require(len(raw) <= CA_MAX_BYTES, "SUPABASE_CA_SIZE_FAILED")
    require(hashlib.sha256(raw).hexdigest() == CA_SHA256, "SUPABASE_CA_HASH_FAILED")
    require(raw.startswith(b"-----BEGIN CERTIFICATE-----\n")
            and raw.endswith(b"-----END CERTIFICATE-----\n"),
            "SUPABASE_CA_FORMAT_FAILED")
    path = Path(work) / CA_NAME
    try:
        with path.open("xb") as output:
            require(output.write(raw) == len(raw), "SUPABASE_CA_WRITE_FAILED")
    except RuntimeError:
        raise
    except OSError:
        raise RuntimeError("SUPABASE_CA_WRITE_FAILED") from None
    require(hashlib.sha256(path.read_bytes()).hexdigest() == CA_SHA256,
            "SUPABASE_CA_WRITE_FAILED")
    return path


def validate_temp_credentials(obj):
    require(isinstance(obj, dict) and set(obj) == {"role", "password", "ttl_seconds"}, "TEMP_ROLE_RESPONSE_REJECTED")
    role, password, ttl = obj["role"], obj["password"], obj["ttl_seconds"]
    require(isinstance(role, str) and TEMP_ROLE.fullmatch(role) and "read" in role and role != "cli_login_postgres",
            "TEMP_ROLE_IDENTITY_REJECTED")
    require(isinstance(password, str) and 12 <= len(password) <= 1024 and not any(ord(c)<32 or ord(c)==127 for c in password),
            "TEMP_ROLE_RESPONSE_REJECTED")
    require(type(ttl) is int and 120 <= ttl <= 900, "TEMP_ROLE_TTL_REJECTED")
    return role, password


def request_temp_credentials(token, opener=None):
    # Explicit owner-local experimental API, fixed project, read_only=true.
    # No redirect, proxy from ambient environment, token logging, retries or storage.
    validate_temp_token(token)
    req = urllib.request.Request(LOGIN_ENDPOINT, data=b'{"read_only":true}', method="POST",
                                 headers={"Authorization": "Bearer "+token, "Content-Type": "application/json",
                                          "Accept": "application/json"})
    opener = opener or urllib.request.build_opener(urllib.request.ProxyHandler({}), NoRedirect())
    try:
        with opener.open(req, timeout=20) as response:
            require(response.geturl()==LOGIN_ENDPOINT and response.status==201, "TEMP_ROLE_API_FAILED")
            raw=response.read(8193)
        require(len(raw)<=8192, "TEMP_ROLE_RESPONSE_REJECTED")
        return validate_temp_credentials(json.loads(raw))
    except (OSError, ValueError, urllib.error.URLError):
        raise RuntimeError("TEMP_ROLE_API_FAILED") from None


def guard_for_role(role):
    if role is None:
        return GUARD
    require(TEMP_ROLE.fullmatch(role) and "read" in role and role != "cli_login_postgres", "TEMP_ROLE_IDENTITY_REJECTED")
    # Never impersonate an administrator, accept a non-expiring role or use
    # SET ROLE. The fixed metadata-only queries still require read-only TLS.
    return (GUARD.replace("current_user='postgres'", "current_user='"+role+"'")
            .replace("session_user='postgres'", "session_user='"+role+"'")
            + " AND NOT pg_has_role(session_user,'postgres','MEMBER')"
            + " AND NOT pg_has_role(session_user,'supabase_admin','MEMBER')"
            + " AND EXISTS(SELECT 1 FROM pg_roles WHERE rolname=session_user"
              " AND NOT rolsuper AND NOT rolcreaterole AND NOT rolcreatedb AND NOT rolreplication"
              " AND rolvaliduntil > clock_timestamp() AND rolvaliduntil < clock_timestamp()+interval '16 minutes')")


def database_env(password, work, role=None):
    env = clean_env()
    env.update(PGHOST=HOST, PGPORT="5432", PGDATABASE="postgres", PGUSER=USER if role is None else role+"."+PROJECT,
               PGSSLMODE="verify-full", PGSSLROOTCERT=str(Path(work) / CA_NAME), PGGSSENCMODE="disable",
               PGCONNECT_TIMEOUT="10", PGCLIENTENCODING="UTF8",
               PGOPTIONS="-c default_transaction_read_only=on -c statement_timeout=15000 -c lock_timeout=2000",
               PGPASSFILE=str(Path(work) / "unused.pgpass"), PGPASSWORD=password)
    return env


def run(args, *, env, work, timeout, code):
    try:
        result = subprocess.run([str(a) for a in args], env=env, cwd=str(work),
                                stdin=subprocess.DEVNULL, stdout=subprocess.PIPE,
                                stderr=subprocess.DEVNULL, timeout=timeout, check=True)
        return result.stdout
    except (OSError, subprocess.SubprocessError):
        raise RuntimeError(code) from None


def restrict_windows_directory(work):
    # No schema bytes are written before the new directory has a verified private DACL.
    root = Path(os.environ["SystemRoot"]) / "System32"
    env = clean_env()
    args = [root / "whoami.exe", "/user", "/fo", "csv", "/nh"]
    rows = list(csv.reader(run(args, env=env, work=work, timeout=10, code="PRIVATE_ACL_FAILED").decode("ascii", errors="replace").splitlines()))
    require(len(rows) == 1 and len(rows[0]) == 2, "PRIVATE_ACL_FAILED")
    sid = rows[0][1]
    require(re.fullmatch(r"S-1-[0-9]+(?:-[0-9]+)+", sid), "PRIVATE_ACL_FAILED")
    env.update(CPI_PRIVATE_DIR=str(work), CPI_EXPECTED_SID=sid)
    env["PATH"] = str(root) + os.pathsep + str(root / "WindowsPowerShell" / "v1.0")
    env["PSModulePath"] = str(root / "WindowsPowerShell" / "v1.0" / "Modules")
    command = ("$ErrorActionPreference='Stop'; "
               # Only load and persist the DACL. PowerShell Set-Acl can request
               # SeSecurityPrivilege (SACL access) even for an access-only edit.
               "$access=[System.Security.AccessControl.AccessControlSections]::Access; "
               "$a=[System.IO.Directory]::GetAccessControl($env:CPI_PRIVATE_DIR,$access); "
               # Replace the entire DACL (not just the current user's ACE), keeping owner/group/SACL.
               # CPython 3.13 mode 0700 may explicitly grant SYSTEM, Administrators and OWNER RIGHTS.
               "$sddl='D:P(A;OICI;FA;;;'+$env:CPI_EXPECTED_SID+')'; "
               "$a.SetSecurityDescriptorSddlForm($sddl,$access); "
               "[System.IO.Directory]::SetAccessControl($env:CPI_PRIVATE_DIR,$a); "
               "$a=[System.IO.Directory]::GetAccessControl($env:CPI_PRIVATE_DIR,$access); "
               "$r=@($a.GetAccessRules($true,$true,[System.Security.Principal.SecurityIdentifier])); "
               "if (-not $a.AreAccessRulesProtected) {exit 21}; "
               "if ($r.Count -ne 1) {exit 22}; "
               "if ($r[0].IdentityReference.Value -ne $env:CPI_EXPECTED_SID) {exit 23}; "
               "if ($r[0].IsInherited -or $r[0].AccessControlType -ne 'Allow') {exit 24}; "
               "if (($r[0].FileSystemRights -band [System.Security.AccessControl.FileSystemRights]::FullControl) "
               "-ne [System.Security.AccessControl.FileSystemRights]::FullControl) {exit 25}; "
               "if ($r[0].InheritanceFlags -ne ([System.Security.AccessControl.InheritanceFlags]::ContainerInherit -bor "
               "[System.Security.AccessControl.InheritanceFlags]::ObjectInherit) -or "
               "$r[0].PropagationFlags -ne [System.Security.AccessControl.PropagationFlags]::None) {exit 26}; "
               "'PRIVATE_ACL_OK'")
    encoded = base64.b64encode(command.encode("utf-16-le")).decode("ascii")
    output = run([root / "WindowsPowerShell" / "v1.0" / "powershell.exe", "-NoLogo", "-NoProfile", "-NonInteractive", "-EncodedCommand", encoded],
                 env=env, work=work, timeout=60, code="PRIVATE_ACL_VERIFY_COMMAND_FAILED")
    require(output.strip() == b"PRIVATE_ACL_OK", "PRIVATE_ACL_FAILED")


def validate_clients(pg, work):
    for name in ("psql", "pg_dump", "pg_restore"):
        binary = Path(pg) / (name + ".exe")
        output = run([binary, "--version"], env=clean_env(), work=work, timeout=10, code="PG17_CLIENT_REQUIRED")
        require(re.fullmatch(rb"" + name.encode("ascii") + rb" \(PostgreSQL\) 17\.[0-9]+(?:\s+.*)?", output.strip()), "PG17_CLIENT_REQUIRED")


def capture(pg, password, work, role=None):
    guard = guard_for_role(role)
    env = database_env(password, work, role)
    pg = Path(pg)
    work = Path(work)
    def query(sql, code):
        return run([pg / "psql.exe", "-XAt", "-w", "-v", "ON_ERROR_STOP=1", "-c", sql],
                   env=env, work=work, timeout=30, code=code).strip()
    try:
        version = query("SELECT current_setting('server_version_num') WHERE " + guard,
                        "PRIVATE_EXPORT_READONLY_AUTH_FAILED")
        require(re.fullmatch(rb"17[0-9]{4}", version), "PRIVATE_EXPORT_READONLY_AUTH_FAILED")
        safe = query("SELECT CASE WHEN " + guard + " AND NOT EXISTS(SELECT 1 FROM pg_foreign_server) "
                     "AND NOT EXISTS(SELECT 1 FROM pg_subscription) THEN 1 ELSE 0 END",
                     "PRIVATE_EXPORT_EXTERNAL_CONNECTION_UNVERIFIABLE")
        require(safe == b"1", "PRIVATE_EXPORT_EXTERNAL_CONNECTION_UNVERIFIABLE")
        roles = query("SELECT coalesce(json_agg(rolname ORDER BY rolname),'[]'::json) FROM pg_roles "
                      "WHERE left(rolname,3)<>'pg_' AND rolname<>'postgres' HAVING " + guard,
                      "PRIVATE_EXPORT_ROLE_NAMES_FAILED")
        require(isinstance(json.loads(roles), list), "PRIVATE_EXPORT_ROLE_NAMES_FAILED")
        (work / "roles.json").write_bytes(roles)
        run([pg / "pg_dump.exe", "-w", "--schema-only", "--format=custom", "--no-publications",
             "--no-subscriptions", "--lock-wait-timeout=2s", "--file=" + str(work / "schema.dump")],
            env=env, work=work, timeout=90, code="PRIVATE_EXPORT_SCHEMA_CAPTURE_FAILED")
    finally:
        env.pop("PGPASSWORD", None)
    listing = run([pg / "pg_restore.exe", "--list", work / "schema.dump"], env=clean_env(),
                  work=work, timeout=30, code="PRIVATE_EXPORT_TOC_FAILED")
    (work / "toc").write_bytes(listing)
    return version.decode("ascii")


def handoff(helper, version, work, gh):
    work = Path(work)
    require(hashlib.sha256(Path(helper).read_bytes()).hexdigest() == HELPER_SHA256, "PRIVATE_EXPORT_HELPER_HASH_FAILED")
    env = clean_env()
    env.update(PYTHONUTF8="1", PYTHONNOUSERSITE="1", GH_PROMPT_DISABLED="1",
               PATH=str(Path(gh).parent) + os.pathsep + str(Path(os.environ["SystemRoot"]) / "System32"))
    bundle = work / "bundle.json"
    run([sys.executable, "-I", "-X", "utf8", helper, "pack", work / "schema.dump", work / "roles.json",
         work / "toc", version, bundle], env=env, work=work, timeout=20, code="PRIVATE_EXPORT_PACK_FAILED")
    expected = hashlib.sha256(bundle.read_bytes()).hexdigest().encode("ascii")
    result = run([sys.executable, "-I", "-X", "utf8", helper, "upload", bundle], env=env,
                 work=work, timeout=180, code="PRIVATE_EXPORT_UPLOAD_FAILED_CHECK_TEMPORARY_SHARDS")
    require(result.splitlines() == [b"PRIVATE_EXPORT_UPLOAD_PASS", b"PRIVATE_EXPORT_BUNDLE_SHA256=" + expected],
            "PRIVATE_EXPORT_UPLOAD_FAILED_CHECK_TEMPORARY_SHARDS")
    return expected.decode("ascii")


def main():
    require(os.name == "nt" and not (os.environ.get("CI") or os.environ.get("GITHUB_ACTIONS")), "TRUSTED_WINDOWS_ADMIN_REQUIRED")
    require(sys.stderr.isatty(), "LOCAL_INTERACTIVE_CONSOLE_REQUIRED")
    require(len(sys.argv) == 2 and sys.argv[1] in (
        "capture-and-upload", "capture-and-upload-temp-readonly",
        "validate-temp-token-format"), "EXPLICIT_CAPTURE_AND_UPLOAD_REQUIRED")
    if sys.argv[1] == "validate-temp-token-format":
        print(validate_temp_token_format())
        return
    helper = Path(__file__).resolve().parent.parent / "qa" / "pos118-private-schema-bundle.py"
    require(hashlib.sha256(helper.read_bytes()).hexdigest() == HELPER_SHA256, "PRIVATE_EXPORT_HELPER_HASH_FAILED")
    pg = Path(os.environ["USERPROFILE"]) / "Downloads" / "CPI-PG17" / "pgsql" / "bin"
    gh = Path(os.environ["ProgramFiles"]) / "GitHub CLI" / "gh.exe"
    require(gh.is_file(), "EXISTING_GITHUB_CLI_REQUIRED")
    with tempfile.TemporaryDirectory(prefix="CPI-POS118-", dir=os.environ["LOCALAPPDATA"]) as directory:
        work = Path(directory)
        restrict_windows_directory(work)
        validate_clients(pg, work)
        obtain_supabase_ca(work)
        run([gh, "auth", "status", "--hostname", "github.com"], env=clean_env(), work=work, timeout=20,
            code="EXISTING_GITHUB_AUTH_REQUIRED")
        role = None
        if sys.argv[1] == "capture-and-upload-temp-readonly":
            token = prompt_masked_secret(
                "Enter the CpiPOS-001 project-only short-lived owner token. "
                "It is validated locally before any Supabase API request.",
                "TEMP_ROLE_TOKEN_INPUT_CANCELLED")
            try:
                role, password = request_temp_credentials(token)
            finally:
                del token
        else:
            password = validate_database_password(prompt_masked_secret(
                "Enter the existing CpiPOS-001 database password. "
                "It stays in this local process.",
                "DATABASE_PASSWORD_INPUT_CANCELLED"))
        try:
            version = capture(pg, password, work, role)
        finally:
            del password
        digest = handoff(helper, version, work, gh)
    print("PRIVATE_EXPORT_UPLOAD_PASS")
    print("PRIVATE_EXPORT_BUNDLE_SHA256=" + digest)


if __name__ == "__main__":
    try:
        main()
    except (Exception, KeyboardInterrupt) as error:
        # Only fixed uppercase reason codes; never echo subprocess stderr or arbitrary input.
        code = str(error) if type(error) is RuntimeError else "PRIVATE_EXPORT_WINDOWS_FAILED"
        if re.fullmatch(r"[A-Z][A-Z0-9_]{3,100}", code) is None:
            code = "PRIVATE_EXPORT_WINDOWS_FAILED"
        raise SystemExit(code) from None
