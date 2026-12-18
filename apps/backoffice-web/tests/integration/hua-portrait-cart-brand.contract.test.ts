import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";
import { huaOrientationScopeKey } from "../../src/lib/hua-pos-orientation";

const read = (file: string) => readFileSync(new URL("../../src/" + file, import.meta.url), "utf8");
const css = read("app/preview/pos/hua-pos-orientation.css");
const sidebar = read("components/pos-preview/pos-shell-sidebar.tsx");
const shell = read("components/pos-ui/pos-shell.tsx");
const sales = read("components/pos/pos-sales-module.tsx");
const table = read("components/pos/pos-table-browser.tsx");
const scope = '.pos-app-root[data-hua-portrait-active="true"]';

describe("Hua authenticated portrait polish", () => {
  it("hides the cart bar only while the actual table browser is mounted", () => {
    expect(css).toContain(scope + " .posui-cart-summary-bar { display: block; flex-shrink: 0; }");
    expect(css).toMatch(/\.posui-shell:has\(\.posui-product-col > \.posui-table-browser\) > \.posui-cart-summary-bar\s*\{\s*display: none;/);
    expect(css).toContain(scope + " .posui-shell:has(.posui-product-col > .posui-table-browser)");
    expect(shell).toContain('<div className="posui-product-col">{productGrid}</div>');
    expect(shell).toContain('{cartSummaryBar ? <div className="posui-cart-summary-bar">');
    expect(table).toContain('className={`posui-table-browser');
    expect(sales).toContain("const showTableBrowser = isTableSalesMode(quickMode) && tableBrowserOpen");
    expect(sales).toContain("showTableBrowser ? renderTableBrowser() :");
    expect(sales).toContain("onClick={() => setCartDrawerOpen(true)}");
  });
  it("preserves custom-logo eligibility and the original CpiPOS fallback; hides only portrait text", () => {
    expect(sidebar).toContain('isCustom&&customBrand&&(!collapsed||isHorizontal)');
    expect(sidebar).toContain('customBrand.logo_url?<img src={customBrand.logo_url}');
    expect(sidebar).toContain('className="pos-shell-sidebar__logo-mark"');
    expect(sidebar).toContain('pos-shell-sidebar__custom-brand-copy');
    expect(css).toContain(scope + ' .pos-shell-sidebar__brand:has(> .pos-shell-sidebar__custom-brand > img) > .pos-shell-sidebar__logo');
    expect(css).toContain(scope + ' .pos-shell-sidebar__brand > .pos-shell-sidebar__custom-brand:has(> img)');
    expect(css).toContain(scope + ' .pos-shell-sidebar__custom-brand-copy {');
    expect(css).toMatch(/\.pos-shell-sidebar__custom-brand-copy\s*\{\s*display: none;/);
  });
  it("retains the existing authenticated Hua branch scope", () => {
    const session = {tenant_id:"81c69db0-930a-4312-9319-80fcf61b4449",branch_id:"98845064-c288-42ad-bf7c-80185e40c90b",device_id:"TEST",device_code:"TEST",role:"staff"};
    expect(huaOrientationScopeKey(session)).toBeTruthy();
    expect(huaOrientationScopeKey({...session, branch_id:"other"})).toBeNull();
    expect(huaOrientationScopeKey({...session, tenant_id:"other"})).toBeNull();
  });
});
