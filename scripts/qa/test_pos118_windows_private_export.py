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
        self.assertEqual(e["PGSSLROOTCERT"], "system")
        self.assertIn("default_transaction_read_only=on", e["PGOPTIONS"])
        self.assertEqual(e["PGPASSWORD"], "synthetic")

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
