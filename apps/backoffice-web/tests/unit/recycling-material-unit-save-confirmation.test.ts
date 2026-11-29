import {describe,it,expect} from "vitest";
import {isSavedRecyclingPriceUnit} from "../../src/lib/recycling-price-units";
import {readFileSync} from "node:fs";
import {resolve} from "node:path";
const row={id:"material-1",sell_unit:"piece",metadata:{business_mode:"recycling",recycling_price_basis:"piece",recycling_price_unit:"carton"}};
describe("material price unit save confirmation",()=>{
 it("requires persisted unit, basis, business mode and material identity",()=>{
  expect(isSavedRecyclingPriceUnit(row,"material-1","carton")).toBe(true);
  expect(isSavedRecyclingPriceUnit(row,"material-1","piece")).toBe(false);
  expect(isSavedRecyclingPriceUnit(row,"different","carton")).toBe(false);
  expect(isSavedRecyclingPriceUnit({...row,sell_unit:"kg"},"material-1","carton")).toBe(false);
  expect(isSavedRecyclingPriceUnit({...row,metadata:{...row.metadata,recycling_price_unit:"kg"}},"material-1","carton")).toBe(false);
  expect(isSavedRecyclingPriceUnit(null,"material-1","carton")).toBe(false);
  expect(isSavedRecyclingPriceUnit({},undefined,"carton")).toBe(false);
 });
 it("checks both the mutation and database readback before closing the editor",()=>{
  const api=readFileSync(resolve(process.cwd(),"src/app/api/pos/recycling/catalog/route.ts"),"utf8");
  const ui=readFileSync(resolve(process.cwd(),"src/components/pos/recycling-stock-workspace.tsx"),"utf8");
  expect(api).toContain("isSavedRecyclingPriceUnit(data, id ?? undefined, priceUnit)");
  expect(api).toContain("isSavedRecyclingPriceUnit(persisted,data.id,priceUnit)");
  expect(api).toContain("ok({ material: persisted })");
  expect(ui).toContain("isSavedRecyclingPriceUnit(material,editing.id,editing.price_unit)");
  expect(ui).not.toContain("payload?.data?.material?.id || editing.id");
 });
});
