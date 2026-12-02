import { test } from "node:test";
import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { resolve } from "node:path";

const root = fileURLToPath(new URL("../../", import.meta.url));
const groups = { core: 15, shared: 14, custom: 13, policy: 8, "customer-display": 30 };
const hex = /^[0-9a-f]{40}$/;

function findDrift(entries, readBlob) {
  const drift = [];
  for (const entry of entries) {
    let actual;
    try { actual = readBlob(entry.path); }
    catch { actual = "missing/unreadable"; }
    if (actual !== entry.blob) drift.push({ path: entry.path, expected: entry.blob, actual });
  }
  return drift;
}

test("stable package gate detects modified or removed protected files", () => {
  const entries = [
    { path: "unchanged", blob: "a".repeat(40) },
    { path: "modified", blob: "b".repeat(40) },
    { path: "removed", blob: "c".repeat(40) }
  ];
  const changed = findDrift(entries, (path) => {
    if (path === "removed") throw new Error("missing");
    return path === "unchanged" ? "a".repeat(40) : "d".repeat(40);
  });
  assert.deepEqual(changed.map(entry => entry.path), ["modified", "removed"]);
});

test("approved Core, CUSTOM, shared and release-policy baseline must not drift accidentally", () => {
  const seen = new Set();
  const entries = [];
  for (const [group, minimumCount] of Object.entries(groups)) {
    const manifest = JSON.parse(readFileSync(resolve(root, "docs/ops/stable-baseline-" + group + ".json"), "utf8"));
    assert.equal(manifest.version, 1);
    assert.equal(manifest.group, group);
    assert.match(manifest.baseline, hex);
    assert.ok(Array.isArray(manifest.files) && manifest.files.length >= minimumCount, "Protected entries were removed from " + group);
    for (const entry of manifest.files) {
      assert.ok(typeof entry.path === "string" && !entry.path.startsWith("/") && !entry.path.split("/").includes(".."), "Invalid protected path");
      assert.match(entry.blob, hex);
      assert.ok(!seen.has(entry.path), "Duplicate protected path: " + entry.path);
      seen.add(entry.path);
      entries.push(entry);
    }
  }
  const drift = findDrift(entries, path => execFileSync("git", ["hash-object", "--", path], {
    cwd: root, encoding: "utf8", stdio: ["ignore", "pipe", "ignore"]
  }).trim());
  assert.deepEqual(drift, [], "Stable package source drift. Follow docs/ops/STABLE-PACKAGE-CHANGE-CONTROL.md; do not refresh fingerprints merely to make CI green.");
});
