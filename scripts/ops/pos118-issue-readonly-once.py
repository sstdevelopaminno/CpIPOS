#!/usr/bin/env python3
"""One owner-approved protected API request, then a separate read-only capture."""
import hashlib
import json
import os
from pathlib import Path
import re
import ssl
import subprocess
import sys
import urllib.error
import urllib.parse
import urllib.request

ROOT = Path(__file__).resolve().parents[2]
CAPTURE = ROOT/"scripts/ops/pos118-cloud-readonly-schema.py"
CAPTURE_SHA = "f4fbfef4b34c8425ce70033e9b68d26fa50c954afd0f630e8eaf1510ce9fcd25"
PROJECT = "deejlitaivfnsbwqdugy"
ENDPOINT = "https://api.supabase.com/v1/projects/" + PROJECT + "/cli/login-role"
ROLE = "cli_login_supabase_read_only_user"
HOST = "aws-1-ap-south-1.pooler.supabase.com"
TOKEN_KEY = "CPI_POS118_ONE_SHOT_ROLE_ISSUER"

class Rejected(RuntimeError):
    pass

def require(ok, code):
    if not ok:
        raise Rejected(code)

def role_uri(obj):
    require(isinstance(obj, dict) and set(obj) == {"role", "password", "ttl_seconds"},
            "NATIVE_ROLE_RESPONSE_SHAPE_REJECTED")
    require(obj["role"] == ROLE and type(obj["ttl_seconds"]) is int
            and 60 <= obj["ttl_seconds"] <= 7200, "NATIVE_ROLE_OR_TTL_REJECTED")
    pw = obj["password"]
    require(isinstance(pw, str) and 16 <= len(pw) <= 256
            and not any(ord(c) <= 32 or ord(c) == 127 for c in pw),
            "NATIVE_ROLE_PASSWORD_REJECTED")
    return ("postgresql://" + ROLE + "." + PROJECT + ":" +
            urllib.parse.quote(pw, safe="") + "@" + HOST +
            ":5432/postgres?sslmode=verify-full")

def check_main():
    require(os.environ.get("GITHUB_ACTIONS") == "true"
            and os.environ.get("GITHUB_REPOSITORY") == "sstdevelopaminno/CpIPOS"
            and os.environ.get("GITHUB_REF") == "refs/heads/main"
            and os.environ.get("GITHUB_EVENT_NAME") == "workflow_dispatch"
            and os.environ.get("CPI_SCHEMA_PREFLIGHT_ENABLED") == "true"
            and os.environ.get("CPI_POS118_ISSUE_ONCE_REQUESTED") == "true",
            "NATIVE_ISSUER_PROTECTED_MAIN_REQUIRED")
    require(not any(os.environ.get(k) for k in ("CPI_SCHEMA_DATABASE_URL", "DATABASE_URL",
              "PGPASSWORD", "SUPABASE_DB_PASSWORD", "SUPABASE_ACCESS_TOKEN")),
            "NATIVE_ISSUER_UNEXPECTED_CREDENTIAL")
    require(not any(k.startswith("CPI_POS118_SCHEMA_EXPORT_") for k in os.environ),
            "NATIVE_ISSUER_UNEXPECTED_ARCHIVE")
    require(hashlib.sha256(CAPTURE.read_bytes()).hexdigest() == CAPTURE_SHA,
            "NATIVE_ISSUER_CAPTURE_PIN_MISMATCH")

class NoRedirect(urllib.request.HTTPRedirectHandler):
    def redirect_request(self, *args, **kwargs):
        return None

def issue_once(token):
    require(isinstance(token,str) and re.fullmatch(r"sbp_fc[a-zA-Z0-9_-]{20,256}",token) is not None,
            "NATIVE_ISSUER_SCOPED_TOKEN_REQUIRED")
    # Exactly one POST to the official project-bound endpoint. No retries,
    # redirects, proxy configuration, other API request, response logging,
    # token file or arbitrary override.
    opener = urllib.request.build_opener(urllib.request.ProxyHandler({}),
                 urllib.request.HTTPSHandler(context=ssl.create_default_context()), NoRedirect())
    request = urllib.request.Request(ENDPOINT, method="POST",
                   data=b'{"read_only":true}',
                   headers={"Authorization":"Bearer "+token,
                            "Content-Type":"application/json", "Accept":"application/json"})
    try:
        with opener.open(request, timeout=20) as response:
            require(response.status == 201, "NATIVE_ROLE_ISSUE_STATUS_REJECTED")
            raw = response.read(8193)
            require(len(raw) <= 8192, "NATIVE_ROLE_RESPONSE_TOO_LARGE")
            return role_uri(json.loads(raw))
    except Rejected:
        raise
    except urllib.error.HTTPError as exc:
        status = exc.code
        raise Rejected("NATIVE_ROLE_ISSUE_HTTP_"+str(status)
                       if status in (401,403,429,500) else "NATIVE_ROLE_ISSUE_HTTP_REJECTED") from None
    except Exception:
        raise Rejected("NATIVE_ROLE_ISSUE_FAILED") from None

def capture_env(uri):
    env = {k: v for k,v in os.environ.items() if k in
           ("PATH","HOME","TMPDIR","LANG","GITHUB_ACTIONS","GITHUB_REF",
            "GITHUB_REPOSITORY","GITHUB_EVENT_NAME","CPI_SCHEMA_PREFLIGHT_ENABLED")}
    env["CPI_SCHEMA_DATABASE_URL"] = uri
    return env

def selftest():
    require(hashlib.sha256(CAPTURE.read_bytes()).hexdigest() == CAPTURE_SHA,
            "ISSUER_SELFTEST_CAPTURE_PIN")
    sample = {"role": ROLE,"password":"synthetic-only%40password123456789","ttl_seconds":600}
    require("synthetic-only%2540password123456789" in role_uri(sample),
            "ISSUER_SELFTEST_ENCODING")
    for bad in (dict(sample,role="cli_login_postgres"),dict(sample,ttl_seconds=0),
                dict(sample,ttl_seconds=7201),dict(sample,password="short"),
                dict(sample,ttl_seconds=True),dict(sample,extra="x")):
        try:
            role_uri(bad)
        except Rejected:
            continue
        raise Rejected("ISSUER_SELFTEST_REJECT")
    env = capture_env("synthetic")
    require(TOKEN_KEY not in env and "SUPABASE_ACCESS_TOKEN" not in env,
            "ISSUER_SELFTEST_SECRET_ENV")
    print("POS118_NATIVE_ROLE_ISSUER_SELFTEST_PASS",flush=True)

def main():
    if sys.argv[1:] == ["--selftest"]:
        selftest()
        return
    require(not sys.argv[1:],"NATIVE_ISSUER_INVALID_ARGUMENTS")
    check_main()
    token = os.environ.pop(TOKEN_KEY,"")
    try:
        uri = issue_once(token)
    finally:
        del token
    # The PAT is never passed into the capture/rehearsal process or file.
    print("POS118_NATIVE_TEMP_READONLY_ROLE_ISSUED",flush=True)
    env = capture_env(uri)
    del uri
    try:
        result = subprocess.run([sys.executable,"-B",str(CAPTURE)],cwd=ROOT,
                                env=env, stdin=subprocess.DEVNULL,
                                timeout=1080, check=False)
        require(result.returncode == 0,"NATIVE_ISSUED_ROLE_REHEARSAL_FAILED")
    finally:
        env.pop("CPI_SCHEMA_DATABASE_URL",None)

if __name__ == "__main__":
    try:
        main()
    except Rejected as exc:
        print(str(exc),file=sys.stderr)
        raise SystemExit(1) from None
    except (Exception,KeyboardInterrupt):
        raise SystemExit("NATIVE_ROLE_ISSUER_RUNTIME_FAILED") from None
