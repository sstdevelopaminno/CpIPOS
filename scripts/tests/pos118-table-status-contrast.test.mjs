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

test("base/list palette maintains distinct card and badge colors with readable text", () => {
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

test("base palette, labels, selection and QR dot remain separate", () => {
  assert.match(browser, /tableStatuses\.map\(\(status\)/);
  assert.match(browser, /getTableStatusLabel\(lang, status\)/);
  assert.match(browser, /getTableStatusLabel\(lang, table\.status\)/);
  assert.match(browser, /pos118StatusContrast \? ` status-\$\{table\.status\}`/);
  assert.match(css, /\.is-pos118-status-contrast :is\(\.floor-node, \.posui-table-chip\)/);
  assert.match(css, /span:not\(\.posui-table-chip__qr-dot\)/);
  assert.match(css, /\.is-selected,[\s\S]*?:focus-visible \{\s*outline:/);
  assert.match(browser, /disabled=\{isBusy \|\| tableSwitching \|\| !selectable\}/);
});


test("base/list available and occupied retain their original colors", () => {
  assert.match(css, /\.status-available \{\s*--table-status-bg: #dcfce7;\s*--table-status-accent: #15803d;/);
  assert.match(css, /\.status-occupied \{\s*--table-status-bg: #ffedd5;\s*--table-status-accent: #c2410c;/);
});

test("POS118 floor outline palette uses accessible green, orange and dark orange on white", () => {
  const scope = ".posui-table-browser.is-pos118-status-contrast.is-hua-floor";
  const rules = css.slice(css.indexOf("/* POS-118 floor view only:"));
  assert.ok(rules.startsWith("/* POS-118 floor view only:"));
  const palette = {
    available: ["4d9968", "166534"],
    occupied: ["ea580c", "c2410c"],
    ordering: ["ea580c", "c2410c"],
    pending_payment: ["9a3412", "9a3412"]
  };
  for (const [status, [border, text]] of Object.entries(palette)) {
    const rule = [...rules.replace(/\/\*[\s\S]*?\*\//g, "").matchAll(/([^{}]+)\{([^{}]+)\}/g)]
      .find(([, selector]) => selector.split(",").some(part => part.trim() === scope + " .status-" + status));
    assert.ok(rule, status);
    assert.ok(rule[2].includes("--pos118-floor-border: #" + border + ";"), status);
    assert.ok(rule[2].includes("--table-status-accent: #" + text + ";"), status);
    assert.ok(contrast("ffffff", border) >= 3, status + " outline");
    assert.ok(contrast("ffffff", text) >= 4.5, status + " label");
  }
  assert.notEqual(palette.occupied[0], palette.pending_payment[0]);
  assert.match(rules, /\.is-hua-floor \.floor-node \{\s*background: #fff;\s*border-color: var\(--pos118-floor-border, var\(--table-status-accent, #475569\)\);/);
  assert.match(rules, /\.is-hua-floor \.floor-node > \.table-status-badge \{\s*background: transparent;\s*color: var\(--table-status-accent, #475569\) !important;/);
  assert.doesNotMatch(rules, /\.status-(reserved|disabled)\s*\{|\.posui-table-chip|pointer-events|outline:|width:|height:/);
  for (const [, selector] of rules.replace(/\/\*[\s\S]*?\*\//g, "").matchAll(/([^{}]+)\{[^{}]+\}/g)) {
    // Every rule must require both the exact POS-118 branch condition and the existing floor-mode class.
    assert.ok(selector.trim().startsWith(scope + " "), selector);
  }
  assert.match(browser, /huaSales && tableViewMode === "floor" \? " is-hua-floor" : ""/);
});

test("POS118 sales floor hides only the redundant top status legend; list legend remains visible", () => {
  const baseLegend = /\.posui-table-browser\.is-pos118-status-contrast \.pos118-table-status-legend \{\s*display: flex;/;
  assert.match(css, baseLegend);
  const rules = css.slice(css.indexOf("/* POS-118 floor view only:"));
  const blocks = [...rules.replace(/\/\*[\s\S]*?\*\//g, "").matchAll(/([^{}]+)\{([^{}]+)\}/g)];
  const displayBlocks = blocks.filter(([, , declarations]) => /\bdisplay\s*:/.test(declarations));
  assert.equal(displayBlocks.length, 1);
  assert.equal(displayBlocks[0][1].trim(), ".posui-table-browser.is-pos118-status-contrast.is-hua-floor .pos118-table-status-legend");
  assert.equal(displayBlocks[0][2].trim(), "display: none;");
  assert.match(rules, /\.is-hua-floor \.floor-node > \.table-status-badge \{\s*background: transparent;\s*color:/);
  // No change to the table/zone controls or the labels on individual table nodes.
  assert.doesNotMatch(rules, /\.table-zone-tabs|\.posui-table-browser__controls|\.floor-toolbar/);
});
