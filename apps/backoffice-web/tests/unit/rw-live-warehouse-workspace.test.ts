import {describe,it,expect} from "vitest";
import {readFileSync} from "node:fs";
import {parseWarehouseInventory,warehouseUnitMinor} from "../../src/lib/retail-wholesale/live-warehouse-inventory";
const read=(p:string)=>readFileSync(new URL("../../src/"+p,import.meta.url),"utf8");
const row={warehouse_id:"w",code:"MAIN",warehouse_name:"Warehouse",sku:"000123",product_name:"Sample",quantity:"2",carrying_minor:"251",transit_quantity:"1"};
const inventory={warehouse_count:"1",sku_count:"1",quantity:"2",carrying_minor:"251",transit_quantity:"1",filtered_count:"1",page:0,rows:[row]};
describe("RW warehouse workspace",()=>{
 it("validates exact integer strings, retains leading SKU zeros and displays rounded cost",()=>{
  expect(parseWarehouseInventory(inventory)).toEqual(inventory);
  expect(warehouseUnitMinor("2","251")).toBe("126");
  expect(warehouseUnitMinor("0","0")).toBeNull();
  expect(warehouseUnitMinor("3","9007199254740993")).toBe("3002399751580331");
  for(const x of [{...inventory,quantity:2},{...inventory,transit_quantity:"-1"},{...inventory,rows:[{...row,carrying_minor:"1.2"}]},{...inventory,rows:Array(51).fill(row)}])expect(parseWarehouseInventory(x)).toBeNull();
 });
 it("keeps owner scoped read and no caller tenant or branch",()=>{
  const api=read("app/api/backoffice/rw-live-warehouse/inventory/route.ts");
  expect(api).toContain('a.branchRole!=="owner"');
  expect(api).toContain('p_tenant:a.tenantId,p_branch:a.branchId,p_actor:a.userId');
  expect(api).toContain('k!=="page"&&k!=="q"');
 });
 it("loads procurement and transfer only after visiting an enabled tab, preserving mounted drafts",()=>{
  const ui=read("components/pos-preview/rw-warehouse-live-workspace.tsx");
  expect(ui).toContain("useState({procurement:false,transfer:false})");
  expect(ui).toContain("if(next===tab||!items.some(item=>item.key===next&&item.enabled))return;");
  expect(ui).toContain('if(next==="transfer")setVisited(v=>({...v,transfer:true}));');
  expect(ui).toContain('if(next==="master"||next==="purchase"||next==="receive")setVisited(v=>({...v,procurement:true}));');
  expect(ui).toContain('visited.procurement&&(master||purchasing||receipt)&&<div hidden={tab!=="master"&&tab!=="purchase"&&tab!=="receive"}>');
  expect(ui).toContain('visited.transfer&&transfer&&<div hidden={tab!=="transfer"}>');
  expect(ui).not.toContain('setVisited({procurement:false,transfer:false})');
 });
 it("bounds overview GET without showing zero stock or accepting stale responses",()=>{
  const ui=read("components/pos-preview/rw-warehouse-live-workspace.tsx");
  expect(ui).toContain('if(!canRead||tab!=="overview")return;');
  expect(ui).toContain("const deadline=window.setTimeout(()=>{if(c.signal.aborted)return;c.abort();setData(null);setFailed(true);},12000);");
  expect(ui).toContain('cache:"no-store",signal:c.signal');
  expect(ui).toContain("if(!c.signal.aborted){setData(parsed);setFailed(false);}");
  expect(ui).toContain(".finally(()=>window.clearTimeout(deadline))");
  expect(ui).toContain("return()=>{window.clearTimeout(deadline);c.abort();};");
  expect(ui).toContain('aria-busy={canRead&&!current&&!failed}');
 });
 it("removes the technical banner but retains live gate and pending command retry",()=>{
  const ui=read("components/pos-preview/rw-warehouse-live-workspace.tsx");
  expect(ui).not.toContain("ยังไม่เปิดรับ/โอนสินค้าจริง");
  expect(ui).toContain("disabled={!item.enabled}");
  expect(ui).toContain('mode={tab==="master"?"master":tab==="receive"?"receive":"purchase"}');
  const transfer=read("components/pos-preview/rw-live-transfer-draft.tsx");
  expect(transfer).toContain("pending.current.payload");
  expect(transfer).toContain("data.executionEnabled");
  expect(transfer).toContain("qty<=remaining");
  const api=read("app/api/backoffice/rw-live-transfer/route.ts");
  expect(api).toContain('created_by!==common.p_actor');
  expect(api).toContain('process.env.RW_LIVE_TRANSFER_EXECUTION_ENABLED==="true"');
 });
});
