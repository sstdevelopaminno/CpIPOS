import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";

const read = (path) => readFileSync(new URL("../../" + path, import.meta.url), "utf8");
const browser = read("apps/backoffice-web/src/components/pos/pos-table-browser.tsx");
const css = read("apps/backoffice-web/src/app/hua-sales-floor.css");
const statuses = ["available", "occupied", "ordering", "pending_payment", "reserved", "disabled"];
const luminance = (hex) => {
  const rgb = hex.match(/../g).map(value => {
    const n = parseInt(value, 16) / 255;
    return n <= 0.04045 ? n / 12.92 : ((n + 0.055) / 1.055) ** 2.4;
  });
  return rgb[0] * 0.2126 + rgb[1] * 0.7152 + rgb[2] * 0.0722;
};
const contrast = (a, b) => {
  const values = [luminance(a), luminance(b)].sort((x, y) => y - x);
  return (values[0] + 0.05) / (values[1] + 0.05);
};

test("POS118 status contrast fails closed for empty, unknown or mixed branch rows", () => {
  const expr = browser.match(/const pos118StatusContrast = ([^;]+);/)?.[1];
  assert.ok(expr);
  const isScoped = new Function("visibleTables", "isPos118TableBranch", "return " + expr);
  const predicate = (id) => id === "pos118";
  assert.equal(isScoped([], predicate), false);
  assert.equal(isScoped([{ branch_id: "other" }], predicate), false);
  assert.equal(isScoped([{}], predicate), false);
  assert.equal(isScoped([{ branch_id: "pos118" }, { branch_id: "other" }], predicate), false);
  assert.equal(isScoped([{ branch_id: "pos118" }, { branch_id: "pos118" }], predicate), true);
});

test("all real statuses have distinct card and badge colors with readable text", () => {
  const backgrounds = new Set();
  const accents = new Set();
  for (const status of statuses) {
    const rule = css.match(new RegExp("\\.posui-table-browser\\.is-pos118-status-contrast \\.status-" + status + " \\{([^}]+)\\}"))?.[1];
    assert.ok(rule, status);
    const bg = rule.match(/--table-status-bg: #([0-9a-f]{6});/)?.[1];
    const accent = rule.match(/--table-status-accent: #([0-9a-f]{6});/)?.[1];
    assert.ok(bg && accent);
    assert.ok(contrast("ffffff", accent) >= 4.5, status + " badge");
    assert.ok(contrast("0f172a", bg) >= 4.5, status + " card name");
    assert.ok(contrast(accent, bg) >= 3, status + " border");
    backgrounds.add(bg);
    accents.add(accent);
  }
  assert.equal(backgrounds.size, statuses.length);
  assert.equal(accents.size, statuses.length);
});

test("floor and list share the scoped palette; labels, selection and QR dot remain separate", () => {
  assert.match(browser, /tableStatuses\.map\(\(status\)/);
  assert.match(browser, /getTableStatusLabel\(lang, status\)/);
  assert.match(browser, /getTableStatusLabel\(lang, table\.status\)/);
  assert.match(browser, /pos118StatusContrast \? ` status-\$\{table\.status\}`/);
  assert.match(css, /\.is-pos118-status-contrast :is\(\.floor-node, \.posui-table-chip\)/);
  assert.match(css, /span:not\(\.posui-table-chip__qr-dot\)/);
  assert.match(css, /\.is-selected,[\s\S]*?:focus-visible \{\s*outline:/);
  assert.match(browser, /disabled=\{isBusy \|\| tableSwitching \|\| !selectable\}/);
});


test("available and occupied use softer card backgrounds with prominent accessible accents", () => {
  assert.match(css, /\.status-available \{\s*--table-status-bg: #dcfce7;\s*--table-status-accent: #15803d;/);
  assert.match(css, /\.status-occupied \{\s*--table-status-bg: #ffedd5;\s*--table-status-accent: #c2410c;/);
});
