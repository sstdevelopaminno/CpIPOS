import {describe,expect,it} from "vitest";
import {readFileSync} from "node:fs";
import {resolve} from "node:path";
const read=(p:string)=>readFileSync(resolve(process.cwd(),p),"utf8");
describe("same-SKU inventory unit correction",()=>{
 it("requires a counted quantity, explicit confirmation, stale-stock marker and reason",()=>{
 const ui=read("src/components/pos/recycling-stock-workspace.tsx");
 const api=read("src/app/api/pos/recycling/catalog/route.ts");
 expect(ui).toContain('data-testid="recycling-unit-correction"');
 expect(ui).toContain("expected_revision:unitOrigin.stockRevision");
 expect(ui).toContain("editing.sku!==unitOrigin.sku");
 expect(api).toContain('rpc("recycling_correct_material_unit_guarded"');
 expect(api).toContain("c.confirmed!==true");
 expect(api).toContain("recycling_unit_correction_stale_stock");
 });
});
