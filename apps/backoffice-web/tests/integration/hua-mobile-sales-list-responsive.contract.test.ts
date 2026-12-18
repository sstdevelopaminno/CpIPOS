import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";
import { huaOrientationScopeKey } from "../../src/lib/hua-pos-orientation";

const workspace = readFileSync(new URL("../../src/components/pos-preview/pos-sales-list-workspace.tsx", import.meta.url), "utf8");
const css = readFileSync(new URL("../../src/app/preview/pos/hua-pos-orientation.css", import.meta.url), "utf8");
const mobileCss = css.slice(css.indexOf("/* Hua standard sales history only"));
const cards = workspace.slice(workspace.indexOf('{portraitActive ? (\n            <div className="hua-sales-list-mobile hidden">'), workspace.indexOf('{sortedRows.length ? <div className="hua-sales-list-pagination'));
const tenant = "81c69db0-930a-4312-9319-80fcf61b4449";
const branch = "98845064-c288-42ad-bf7c-80185e40c90b";

describe("Hua authorized mobile sales history UI", () => {
  it("scopes the new rules to the existing authenticated portrait pilot and exact report", () => {
    expect(huaOrientationScopeKey({tenant_id:tenant,branch_id:branch,device_id:"test-device",device_code:"TEST",role:"staff"})).toBeTruthy();
    expect(huaOrientationScopeKey({tenant_id:"foreign",branch_id:branch,device_id:"test-device",device_code:"TEST",role:"staff"})).toBeNull();
    expect(huaOrientationScopeKey({tenant_id:tenant,branch_id:"foreign",device_id:"test-device",device_code:"TEST",role:"staff"})).toBeNull();
    expect(workspace).toContain("const { portraitActive } = useHuaOrientation()");
    expect(mobileCss).toContain('.pos-app-root[data-hua-portrait-active="true"] .pos-app-content-area:has(> .hua-sales-list-workspace)');
    expect(mobileCss).toContain("@media screen and (max-width: 767px)");
    expect(mobileCss).toContain('.pos-app-root[data-hua-portrait-active="true"] .hua-sales-list-table-scroll { display: none; }');
    expect(workspace).toContain('min-w-[1200px] w-full text-sm');
  });
  it("gives portrait history one vertical scroll owner with compact controls and visible pagination", () => {
    expect(mobileCss).toMatch(/\.hua-sales-list-workspace\s*\{[^}]*min-height: 0;[^}]*overflow-x: hidden;[^}]*overflow-y: auto;[^}]*touch-action: pan-x pan-y;/);
    expect(mobileCss).toMatch(/\.hua-sales-list-controls\s*\{[^}]*grid-template-columns: repeat\(3, minmax\(0, 1fr\)\)/);
    expect(mobileCss).toMatch(/\.hua-sales-list-metrics\s*\{[^}]*grid-template-columns: repeat\(2, minmax\(0, 1fr\)\)/);
    expect(mobileCss).toMatch(/\.hua-sales-list-pagination\s*\{[^}]*flex-wrap: wrap;/);
    expect(mobileCss).toMatch(/\.hua-sales-list-modal-layer > div\s*\{[^}]*max-height: calc\(100dvh - 16px\);[^}]*overflow-y: auto;/);
  });
  it("renders the same paginated rows, monetary totals, fields and guarded bill actions", () => {
    expect(cards).toContain("!pagedRows.length");
    expect(cards).toContain("pagedRows.map((row)");
    for (const field of ["row.billNo","row.openedAt","row.tableLabel","row.items","row.paymentStatus","row.saleStatus","row.cashier","branch?.name","money(row.total, lang, row.currencyCode)"]) expect(cards).toContain(field);
    expect(cards).toContain("setSelectedDetailRow(row)");
    expect(cards).toContain('requestAction({ type: "edit", row, approvalAction: "sales_record_edit" })');
    expect(cards).toContain('requestAction({ type: "delete", row, approvalAction: "sales_record_delete" })');
    expect(cards).toContain('disabled={!canManage || mutationBusy || row.saleStatus === "void"}');
    expect(cards).not.toContain("fetch(");
    expect(workspace).toContain('refreshEndpoint = "/api/pos/sales-list"');
  });
});
