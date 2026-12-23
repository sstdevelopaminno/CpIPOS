import hashlib
import importlib.util
import os
from pathlib import Path
import subprocess
import tempfile
import unittest
from unittest.mock import patch

ROOT = Path(__file__).resolve().parents[1]
SPEC = importlib.util.spec_from_file_location("windows_export", ROOT / "ops" / "prepare-pos118-private-schema-export-windows.py")
M = importlib.util.module_from_spec(SPEC)
SPEC.loader.exec_module(M)


class ExportTests(unittest.TestCase):
    def test_pinned_helper(self):
        self.assertEqual(hashlib.sha256((ROOT / "qa" / "pos118-private-schema-bundle.py").read_bytes()).hexdigest(), M.HELPER_SHA256)

    def test_environment_pins_primary_and_rejects_ambient_overrides(self):
        with patch.dict(os.environ, {"PGHOSTADDR": "other", "PGSERVICE": "other", "PGPASSWORD": "sentinel", "PGSSLMODE": "disable", "SSL_CERT_FILE": "other", "GH_TOKEN": "sentinel"}):
            e = M.database_env("synthetic", Path("private-dir"))
        for key in ("PGHOSTADDR", "PGSERVICE", "SSL_CERT_FILE", "GH_TOKEN"):
            self.assertNotIn(key, e)
        self.assertEqual(e["PGHOST"], "aws-1-ap-south-1.pooler.supabase.com")
        self.assertEqual(e["PGUSER"], "postgres.deejlitaivfnsbwqdugy")
        self.assertEqual(e["PGPORT"], "5432")
        self.assertEqual(e["PGSSLMODE"], "verify-full")
        self.assertEqual(e["PGSSLROOTCERT"], str(Path("private-dir") / M.CA_NAME))
        self.assertIn("default_transaction_read_only=on", e["PGOPTIONS"])
        self.assertEqual(e["PGPASSWORD"], "synthetic")

    def test_supabase_ca_fixed_download_and_rejects_tampering(self):
        import io
        self.assertEqual(
            M.CA_URL,
            "https://supabase-downloads.s3-ap-southeast-1.amazonaws.com/prod/ssl/prod-ca-2021.crt",
        )
        self.assertEqual(
            M.CA_SHA256,
            "700723581420dd1ac98fd7e9ac529f0ef210eadcaf87fc868a3ad7d114c2f3b7",
        )
        synthetic = (
            b"-----BEGIN CERTIFICATE-----\n"
            b"synthetic-reviewed-fixture\n"
            b"-----END CERTIFICATE-----\n"
        )

        class Response(io.BytesIO):
            status = 200

            def __init__(self, payload, url):
                super().__init__(payload)
                self.url = url

            def geturl(self):
                return self.url

        class Opener:
            def __init__(self, payload, url=M.CA_URL):
                self.payload = payload
                self.url = url

            def open(self, request, timeout):
                self.request = request
                self.timeout = timeout
                return Response(self.payload, self.url)

        with tempfile.TemporaryDirectory() as directory:
            opener = Opener(synthetic)
            with patch.object(M, "CA_SHA256", hashlib.sha256(synthetic).hexdigest()):
                path = M.obtain_supabase_ca(Path(directory), opener)
            self.assertEqual(path.read_bytes(), synthetic)
            self.assertEqual(opener.request.full_url, M.CA_URL)
            self.assertEqual(opener.request.get_method(), "GET")
            self.assertEqual(opener.timeout, 20)
        for payload, url in ((synthetic + b"tampered", M.CA_URL),
                             (synthetic, "https://example.invalid/changed")):
            with tempfile.TemporaryDirectory() as directory:
                with self.assertRaises(RuntimeError):
                    M.obtain_supabase_ca(Path(directory), Opener(payload, url))
                self.assertFalse((Path(directory) / M.CA_NAME).exists())

    def test_capture_is_schema_only_and_credentials_not_in_args_or_restore_env(self):
        with tempfile.TemporaryDirectory() as directory:
            work = Path(directory)
            observed = []
            def fake(args, *, env, work, timeout, code):
                observed.append((list(map(str, args)), dict(env), timeout, code))
                return [b"170006\n", b"1\n", b'["authenticated"]\n', b"", b"; archive\n"][len(observed)-1]
            with patch.object(M, "run", side_effect=fake):
                self.assertEqual(M.capture(Path("pg"), "synthetic", work), "170006")
            self.assertEqual(len(observed), 5)
            for args, env, timeout, code in observed:
                self.assertNotIn("synthetic", " ".join(args))
                self.assertLessEqual(timeout, 90)
                self.assertNotIn("--data-only", args)
            for args, env, _, _ in observed[:3]:
                self.assertIn(M.GUARD, args[-1])
                self.assertEqual(env["PGSSLMODE"], "verify-full")
                self.assertIn("-w", args)
            args, env, timeout, _ = observed[3]
            self.assertTrue({"--schema-only", "--format=custom", "--no-publications", "--no-subscriptions", "--lock-wait-timeout=2s"}.issubset(args))
            self.assertEqual(timeout, 90)
            self.assertNotIn("PGPASSWORD", observed[4][1])

    def test_temp_role_api_fixed_request_and_reject_unsafe_response(self):
        import io
        import json
        class Response(io.BytesIO):
            status = 201
            def geturl(self):
                return M.LOGIN_ENDPOINT
        class Opener:
            def open(self, request, timeout):
                self.request = request
                self.timeout = timeout
                return Response(json.dumps({"role":"cli_login_readonly","password":"synthetic-password", "ttl_seconds":300}).encode())
        opener = Opener()
        self.assertEqual(M.request_temp_credentials("sbp_synthetic-token", opener), ("cli_login_readonly","synthetic-password"))
        self.assertEqual(opener.request.full_url, M.LOGIN_ENDPOINT)
        self.assertEqual(opener.request.get_method(), "POST")
        self.assertEqual(json.loads(opener.request.data), {"read_only":True})
        self.assertEqual(opener.timeout, 20)
        for role, ttl in (("postgres",300),("cli_login_postgres",300),("cli_login_readonly",1200),("cli_login_readonly",1),("cli_login_readonly';",300)):
            with self.assertRaises(RuntimeError):
                M.validate_temp_credentials({"role":role, "password":"synthetic-password", "ttl_seconds":ttl})
        with self.assertRaises(RuntimeError):
            M.request_temp_credentials("not-a-token", opener)

    def test_masked_dialog_replaces_terminal_input_and_cancel_is_fixed_code(self):
        source = (ROOT / "ops" / "prepare-pos118-private-schema-export-windows.py").read_text(encoding="utf-8")
        self.assertNotIn("getpass", source)
        self.assertNotIn("sys.stdin", source)
        self.assertIn('show="*"', source)
        observed = []
        value = M.prompt_masked_secret(
            "synthetic prompt", "SYNTHETIC_CANCELLED",
            dialog=lambda title, prompt: observed.append((title, prompt)) or "synthetic-secret")
        self.assertEqual(value, "synthetic-secret")
        self.assertEqual(observed, [("CpiPOS POS-118 schema-only export", "synthetic prompt")])
        with self.assertRaisesRegex(RuntimeError, "^SYNTHETIC_CANCELLED$"):
            M.prompt_masked_secret("synthetic prompt", "SYNTHETIC_CANCELLED",
                                   dialog=lambda title, prompt: None)

    def test_temp_token_format_reason_codes_never_echo_secret(self):
        cases = (
            (None, "TEMP_ROLE_TOKEN_TYPE_REJECTED"),
            ("", "TEMP_ROLE_TOKEN_EMPTY"),
            ("not-a-token-secret-value", "TEMP_ROLE_TOKEN_PREFIX_REJECTED"),
            ("sbp_short", "TEMP_ROLE_TOKEN_LENGTH_REJECTED"),
            ("sbp_synthetic-token ", "TEMP_ROLE_TOKEN_CHARACTER_REJECTED"),
        )
        for token, code in cases:
            with self.subTest(code=code):
                with self.assertRaises(RuntimeError) as raised:
                    M.validate_temp_token(token)
                self.assertEqual(str(raised.exception), code)
                if token:
                    self.assertNotIn(str(token), str(raised.exception))
        self.assertEqual(M.validate_temp_token("sbp_synthetic-token"), "sbp_synthetic-token")

    def test_format_only_mode_uses_masked_dialog_without_network(self):
        with patch.object(M.urllib.request, "build_opener") as opener:
            result = M.validate_temp_token_format(
                dialog=lambda title, prompt: "sbp_synthetic-token")
        self.assertEqual(result, "TEMP_ROLE_TOKEN_FORMAT_PASS")
        opener.assert_not_called()

    def test_database_password_format_reason_codes(self):
        cases = ((None, "DATABASE_PASSWORD_TYPE_REJECTED"),
                 ("", "EXISTING_DATABASE_PASSWORD_REQUIRED"),
                 ("synthetic\x00password", "DATABASE_PASSWORD_CHARACTER_REJECTED"))
        for password, code in cases:
            with self.subTest(code=code):
                with self.assertRaisesRegex(RuntimeError, "^" + code + "$"):
                    M.validate_database_password(password)
        self.assertEqual(M.validate_database_password("synthetic password"), "synthetic password")

    def test_temp_capture_never_uses_admin_or_logs_credentials(self):
        with tempfile.TemporaryDirectory() as directory:
            work = Path(directory)
            observed = []
            def fake(args, *, env, work, timeout, code):
                observed.append((list(map(str,args)),dict(env)))
                return [b"170006",b"1",b'["authenticated"]',b"",b"; archive"][len(observed)-1]
            with patch.object(M,"run",side_effect=fake):
                self.assertEqual(M.capture(Path("pg"),"synthetic-password",work,"cli_login_readonly"),"170006")
            for args,env in observed[:3]:
                self.assertIn("current_user='cli_login_readonly'",args[-1])
                self.assertIn("NOT pg_has_role(session_user,'postgres','MEMBER')",args[-1])
                self.assertIn("rolvaliduntil",args[-1])
                self.assertEqual(env["PGUSER"], "cli_login_readonly."+M.PROJECT)
                self.assertNotIn("synthetic-password"," ".join(args))
            self.assertNotIn("PGPASSWORD",observed[4][1])
            with patch.object(M,"run") as m:
                with self.assertRaises(RuntimeError):
                    M.capture(Path("pg"),"synthetic-password",work,"cli_login_postgres")
                m.assert_not_called()

    def test_invalid_preflight_no_dump(self):
        with tempfile.TemporaryDirectory() as directory:
            for results, count in (([b""], 1), ([b"160001"], 1), ([b"170006", b"0"], 2)):
                with patch.object(M, "run", side_effect=results) as mock:
                    with self.assertRaises(RuntimeError):
                        M.capture(Path("pg"), "synthetic", Path(directory))
                    self.assertEqual(mock.call_count, count)

    def test_different_helper_rejected_before_any_upload(self):
        with tempfile.TemporaryDirectory() as directory:
            work = Path(directory)
            helper = work / "other.py"
            helper.write_bytes(b"not reviewed")
            with patch.object(M, "run") as mock:
                with self.assertRaisesRegex(RuntimeError, "PRIVATE_EXPORT_HELPER_HASH_FAILED"):
                    M.handoff(helper, "170006", work, work / "gh.exe")
                mock.assert_not_called()

    @unittest.skipUnless(os.name == "nt", "actual Windows DACL regression")
    def test_actual_windows_dacl(self):
        # Emulate the owner's non-elevated token in this isolated test process.
        # Remove only SeSecurityPrivilege from this process token (not user
        # rights, machine policy, or any other process); never enable privileges.
        import ctypes
        from ctypes import wintypes
        advapi = ctypes.WinDLL("advapi32", use_last_error=True)
        kernel = ctypes.WinDLL("kernel32", use_last_error=True)

        class LUID(ctypes.Structure):
            _fields_ = [("LowPart", wintypes.DWORD), ("HighPart", wintypes.LONG)]

        class LUID_AND_ATTRIBUTES(ctypes.Structure):
            _fields_ = [("Luid", LUID), ("Attributes", wintypes.DWORD)]

        class TOKEN_PRIVILEGES(ctypes.Structure):
            _fields_ = [("PrivilegeCount", wintypes.DWORD), ("Privileges", LUID_AND_ATTRIBUTES * 1)]

        kernel.GetCurrentProcess.restype = wintypes.HANDLE
        kernel.CloseHandle.argtypes = [wintypes.HANDLE]
        kernel.CloseHandle.restype = wintypes.BOOL
        advapi.OpenProcessToken.argtypes = [wintypes.HANDLE, wintypes.DWORD, ctypes.POINTER(wintypes.HANDLE)]
        advapi.OpenProcessToken.restype = wintypes.BOOL
        advapi.LookupPrivilegeValueW.argtypes = [wintypes.LPCWSTR, wintypes.LPCWSTR, ctypes.POINTER(LUID)]
        advapi.LookupPrivilegeValueW.restype = wintypes.BOOL
        advapi.AdjustTokenPrivileges.argtypes = [wintypes.HANDLE, wintypes.BOOL, ctypes.POINTER(TOKEN_PRIVILEGES), wintypes.DWORD, ctypes.c_void_p, ctypes.c_void_p]
        advapi.AdjustTokenPrivileges.restype = wintypes.BOOL
        token = wintypes.HANDLE()
        self.assertTrue(advapi.OpenProcessToken(kernel.GetCurrentProcess(), 0x28, ctypes.byref(token)))
        try:
            luid = LUID()
            self.assertTrue(advapi.LookupPrivilegeValueW(None, "SeSecurityPrivilege", ctypes.byref(luid)))
            privileges = TOKEN_PRIVILEGES()
            privileges.PrivilegeCount = 1
            privileges.Privileges[0].Luid = luid
            privileges.Privileges[0].Attributes = 4  # SE_PRIVILEGE_REMOVED
            ctypes.set_last_error(0)
            self.assertTrue(advapi.AdjustTokenPrivileges(token, False, ctypes.byref(privileges), 0, None, None))
            self.assertIn(ctypes.get_last_error(), (0, 1300))  # absent is also acceptable
        finally:
            kernel.CloseHandle(token)
        root = Path(os.environ["SystemRoot"]) / "System32"
        privs = subprocess.check_output([str(root / "whoami.exe"), "/priv", "/fo", "csv", "/nh"], timeout=20)
        self.assertNotIn(b"SeSecurityPrivilege", privs)
        print("WINDOWS_NO_SESECURITYPRIVILEGE_PASS", flush=True)
        with tempfile.TemporaryDirectory(prefix="CPI-synthetic-", dir=os.environ["LOCALAPPDATA"]) as directory:
            work = Path(directory)
            # Seed an explicit non-user ACE, even on Python versions that do not
            # create mode-0700 directories with explicit Windows default ACEs.
            root = Path(os.environ["SystemRoot"]) / "System32"
            subprocess.run([str(root / "icacls.exe"), str(work), "/grant:r", "*S-1-5-18:(OI)(CI)F"],
                           stdin=subprocess.DEVNULL, stdout=subprocess.DEVNULL,
                           stderr=subprocess.DEVNULL, check=True, timeout=20)
            # Diagnostic output only for synthetic ACL commands; no database login,
            # archive, production credential or GitHub handoff exists in this test.
            def acl_fixture_run(args, *, env, work, timeout, code):
                result = subprocess.run([str(a) for a in args], env=env, cwd=str(work),
                                        stdin=subprocess.DEVNULL, stdout=subprocess.PIPE,
                                        stderr=subprocess.PIPE, timeout=timeout)
                self.assertEqual(result.returncode, 0, f"synthetic ACL command {code}; exit={result.returncode}; stderr={result.stderr[:2000]!r}")
                return result.stdout
            with patch.object(M, "run", side_effect=acl_fixture_run):
                M.restrict_windows_directory(work)
            (work / "synthetic.txt").write_text("synthetic only", encoding="utf-8")


if __name__ == "__main__":
    unittest.main()
