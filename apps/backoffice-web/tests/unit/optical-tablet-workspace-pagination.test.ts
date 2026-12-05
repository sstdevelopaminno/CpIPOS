import {describe,expect,it} from "vitest";
import {opticalPageSlice} from "@/components/pos/optical-list-pager";
import {opticalWorkspacePage,opticalOrderSearch} from "@/lib/optical/optical-workspace-pagination";
import {readFileSync} from "node:fs";
const src=(p:string)=>readFileSync(new URL("../../src/"+p,import.meta.url),"utf8");
describe("Optical tablet workspace list and permission closure",()=>{
 it("makes rows after legacy limits reachable and clamps after deletion",()=>{
  const rows=Array.from({length:123},(_,i)=>i+1);
  expect(opticalPageSlice(rows,9,10).visible).toEqual([81,82,83,84,85,86,87,88,89,90]);
  expect(opticalPageSlice(rows,99,10)).toMatchObject({current:13,start:121,end:123,total:123});
  expect(opticalPageSlice([],5,10)).toMatchObject({current:1,start:0,end:0});
 });
 it("collects deterministic scoped workspace batches without changing checkout defaults",()=>{
  for(const p of ["customers/route.ts","work-orders/overview/route.ts"]){
   const code=src("app/api/pos/optical/"+p);
   expect(code).toContain('params.get("workspace")==="1"');
   expect(code).toContain(".range(page.from,page.to)");
   expect(code).not.toContain("collectPagedShiftRows");
   expect(code).toContain('.order("id",{ascending:true})');
   expect(code).toContain('.eq("tenant_id",');
   expect(code).toContain('.eq("branch_id",');
  }
 });
 it("bounds requested pages and sanitizes search",()=>{
  expect(opticalWorkspacePage(new URLSearchParams("page=3&size=25&q=abc"))).toMatchObject({from:50,to:74,q:"abc"});
  expect(opticalWorkspacePage(new URLSearchParams("page=-9&size=9999&q=a%2Cb%25"))).toMatchObject({page:1,size:10,q:"ab"});
  for(const name of ["O'Connor","O’Connor","Anne-Marie"]){
   const params=new URLSearchParams({q:name});
   expect(opticalWorkspacePage(params).q).toBe(name);
   expect(opticalOrderSearch(name)).toContain("status.ilike.%"+name+"%");
  }
  // Filter delimiters and wildcard controls cannot enter an OR expression.
  expect(opticalWorkspacePage(new URLSearchParams({q:"a),b%*_\""})).q).toBe("ab");
  expect(opticalOrderSearch("123e4567")).toContain("id.gte.123e4567-0000-0000-0000-000000000000");
 });
 it("keeps write gates and replaces native confirmation with an in-app product action",()=>{
  const ui=src("components/pos/optical-stock-workspace.tsx");
  expect(ui).toContain('show("visibility",row)');
  expect(ui).toContain('if(!canManage||!modal||busy)return');
  expect(ui).toContain('disabled={linkedEdit}');
  expect(ui).not.toContain("window.confirm(");
  const api=src("app/api/pos/optical/catalog/route.ts");
  expect(api).toContain("optical_catalog_in_use");
  expect(api).toContain("optical_catalog_inventory_linked");
  expect(src("app/api/pos/optical/customers/manage/route.ts")).toContain('canEdit:scope.permissions.includes("sale:create")');
 });
});
