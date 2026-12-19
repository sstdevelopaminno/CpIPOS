#!/usr/bin/env python3
"""Package reviewed restaurant SQL without connecting to any database."""
import argparse
import hashlib
import os
from pathlib import Path
import re
import subprocess

ROOT = Path(__file__).resolve().parents[1]
SOURCES = [
    "phase2-ingredient-choices",
    "phase3-food-ticket",
    "phase4-order-writer",
    "phase4-protected-adapters",
    "phase5-checkout",
]
MIGRATIONS = ROOT / "supabase/migrations"
HISTORY = ROOT / "docs/ops/custom-restaurant-primary-migration-history-20261219.txt"
NAME = "custom_restaurant_franchise_dormant"

def package():
    parts = [b"-- Reviewed CUSTOM Restaurant candidate package; dormant until scoped release.\n"
             b"-- Generated from five source candidates; preserve all SQL except outer transactions.\n"
             b"begin;\nset local lock_timeout = '3s';\nset local statement_timeout = '60s';\n"]
    for name in SOURCES:
        path = ROOT / "docs/sql/custom-restaurant" / (name + "-candidate.sql")
        raw = path.read_bytes()
        assert len(re.findall(rb"(?mi)^begin;\r?$", raw)) == 1, path
        assert len(re.findall(rb"(?mi)^commit;\r?$", raw)) == 1, path
        assert raw.endswith(b"commit;\n"), path
        body = re.sub(rb"(?m)^begin;\n", b"", raw, count=1)[:-len(b"commit;\n")]
        parts += [b"\n-- Source: " + path.name.encode() + b"\n", body]
    return b"".join(parts) + b"\ncommit;\n"

def git_versions():
    paths = subprocess.check_output(
        ["git", "ls-files", "supabase/migrations"], cwd=ROOT, text=True
    ).splitlines()
    exact = {}
    for path in paths:
        match = re.fullmatch(r"supabase/migrations/(\d{12,17})_[^/]+\.sql", path)
        if match:
            exact.setdefault(match[1], []).append(path)
    return exact

def main():
    parser = argparse.ArgumentParser()
    parser.add_argument("--history-check", action="store_true")
    parser.add_argument("--emit", type=Path)
    args = parser.parse_args()
    payload = package()
    if args.emit:
        args.emit.write_bytes(payload)
        return
    versions = HISTORY.read_text().splitlines()
    assert versions == sorted(set(versions)) and all(re.fullmatch(r"\d{12,17}", v) for v in versions)
    tracked = git_versions()
    existing = sorted(MIGRATIONS.glob("*_" + NAME + ".sql"))
    if args.history_check:
        # Exclude ONLY the scoped candidate from the comparison; do not repair
        # or silently skip any historical migration.
        candidate = {p.name.split("_", 1)[0] for p in existing}
        historical = set(tracked) - candidate
        missing = sorted(set(versions) - historical)
        extra = sorted(historical - set(versions))
        duplicates = sorted(v for v, paths in tracked.items() if len(paths) != 1)
        print(f"PRIMARY_HISTORY={len(versions)} GIT_HISTORY={len(historical)} MISSING={len(missing)} EXTRA={len(extra)} DUPLICATES={len(duplicates)}")
        for label, values in (("MISSING", missing), ("EXTRA", extra), ("DUPLICATE", duplicates)):
            for value in values:
                print(label, value)
        if missing or extra or duplicates:
            raise SystemExit("PRIMARY_HISTORY_DIVERGENCE: full replay is not authorized")
        print("PRIMARY_HISTORY_VERSION_SET_MATCH: schema equivalence still requires verification")
        return
    if not existing:
        # CLI filename registration only. No link, db reset, push or apply.
        assert not subprocess.check_output(["git","status","--porcelain","--","supabase/migrations"], cwd=ROOT).strip()
        # Do not pass any ambient DB credentials to the CLI.
        env = {key: os.environ[key] for key in ("PATH", "HOME", "LANG", "LC_ALL", "TMPDIR") if key in os.environ}
        subprocess.run(["supabase", "--version"], cwd=ROOT, env=env, check=True)
        subprocess.run(["supabase", "migration", "new", NAME], cwd=ROOT, env=env, check=True)
        existing = sorted(MIGRATIONS.glob("*_" + NAME + ".sql"))
        assert len(existing) == 1 and existing[0].stat().st_size == 0
        existing[0].write_bytes(payload)
    assert len(existing) == 1, existing
    path = existing[0]
    match = re.fullmatch(r"(\d{14})_" + NAME + r"\.sql", path.name)
    assert match, path
    version = match[1]
    assert version > max(versions + [v for v in tracked if v != version]), "Candidate version must be strictly later than both histories"
    assert path.read_bytes() == payload, "Registered migration differs from the exact source package"
    print(f"RESTAURANT_MIGRATION_PATH={path.relative_to(ROOT)}")
    print(f"RESTAURANT_MIGRATION_SHA256={hashlib.sha256(payload).hexdigest()}")
    print("RESTAURANT_MIGRATION_PACKAGE_PASS (offline generation/verification only)")

if __name__ == "__main__":
    main()
