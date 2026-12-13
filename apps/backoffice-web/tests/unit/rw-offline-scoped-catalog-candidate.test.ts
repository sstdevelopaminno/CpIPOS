import { readFileSync } from "node:fs";
import { runInNewContext } from "node:vm";
import { describe, expect, it } from "vitest";

const html = readFileSync(new URL("../../public/offline-pos.html", import.meta.url), "utf8");
const start = html.indexOf("function parse(v,d)");
const end = html.indexOf("async function loadProducts()", start);
function setup(snapshot: unknown, scope = "t:b") {
  const localStorage = { getItem: (key: string) => key === "pos_scope_v001" ? scope : key === "pos_sales_snapshot_v001" ? JSON.stringify(snapshot) : null };
  return runInNewContext(html.slice(start, end) + ";({scopedSnapshot,scopedProducts,cartScopeAllowed})", {localStorage}) as {
    scopedSnapshot: () => unknown;
    scopedProducts: (snapshot: unknown, manual: unknown[]) => Array<Record<string, unknown>>;
    cartScopeAllowed: (items: unknown[], snapshot: unknown, manual: unknown[]) => boolean;
  };
}
const product = {id:"p",sku:"123",name:"Product",price:10};
const snapshot = {tenant_id:"t",branch_id:"b",products:[product]};
describe("legacy offline shell scoped catalog candidate", () => {
  it("uses only an exact tenant/branch snapshot, never recursive storage discovery", () => {
    const a = setup(snapshot);
    expect(a.scopedProducts(a.scopedSnapshot(), [])).toHaveLength(1);
    const b = setup(snapshot,"t:other");
    expect(b.scopedSnapshot()).toBeNull();
    expect(html).not.toContain("for(let i=0;i<localStorage.length;i++)");
  });
  it("filters explicitly pending valuation and prevents manual override of the same code", () => {
    const a = setup({...snapshot, products:[{...product,metadata:{rw_opening_valuation_status:"pending_cost"}}]});
    expect(a.scopedProducts(a.scopedSnapshot(), [{id:"manual",code:"123",price:10,offline_scope:"t:b"}])).toHaveLength(0);
  });
  it("does not accept unscoped legacy manual items or cart items from another branch", () => {
    const a = setup(snapshot);
    const s = a.scopedSnapshot();
    expect(a.scopedProducts(s,[{id:"legacy",code:"456",price:10}])).toHaveLength(1);
    expect(a.cartScopeAllowed([{id:"p",code:"123",price:10,offline_scope:"t:other"}],s,[])).toBe(false);
    expect(a.cartScopeAllowed(a.scopedProducts(s,[]),s,[])).toBe(true);
  });
  it("revalidates current catalog and price before queuing a receipt", () => {
    const a = setup(snapshot);
    const items = a.scopedProducts(a.scopedSnapshot(),[]);
    const b = setup({...snapshot,products:[{...product,price:20}]});
    expect(b.cartScopeAllowed(items,b.scopedSnapshot(),[])).toBe(false);
    expect(html).toContain("if(!cartScopeAllowed(cart,scopedSnapshot()");
  });
});
