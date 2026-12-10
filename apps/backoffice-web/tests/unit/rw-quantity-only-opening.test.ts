import {describe,it,expect} from "vitest";
import {readFileSync} from "node:fs";
import {parseRwQuantityOnlyCommand,parseRwQuantityOnlyBulk,recoveredOpeningQuantity} from "@/lib/retail-wholesale/quantity-only-opening";
const branchId="00000000-0000-4000-8000-000000000011";
const productId="00000000-0000-4000-8000-000000000041";
const requestId="00000000-0000-4000-8000-000000000099";
const base={branchId,productId,requestId,expectedUpdatedAt:"2026-12-10T01:02:03.123456+00:00",sellUnit:"แพ็ค",evidence:"fixture count"};
const open={...base,operation:"open",quantity:8};
const resolve={...base,operation:"resolve",unitCost:"2.50"};
describe("RW quantity-only opening boundary",()=>{
 it("preserves evidence, selling unit and microsecond product version",()=>{
  expect(parseRwQuantityOnlyCommand(open)).toEqual(open);
  expect(parseRwQuantityOnlyCommand(resolve)).toEqual({...resolve,unitCost:2.5});
 });
 it("rejects client actors, tenant, mixed operations and invalid quantities or costs",()=>{
  for(const patch of [{tenantId:branchId},{actorId:productId},{approverId:productId},{quantity:0},{quantity:-1},{quantity:1.5},{quantity:1000000000},{quantity:"8"},{unitCost:"2"},{evidence:""},{evidence:"x\ny"},{sellUnit:" "},{expectedUpdatedAt:"yesterday"},{requestId:"bad"}])expect(()=>parseRwQuantityOnlyCommand({...open,...patch})).toThrow();
  for(const unitCost of ["0","-1","1.001","1e2","NaN","Infinity","10000000000",2.5])expect(()=>parseRwQuantityOnlyCommand({...resolve,unitCost})).toThrow();
 });
 it("requires matching unit, positive integer count and matching source sum",()=>{
  const m={catalog_count_source:{unit:"แพ็ค",counted_quantity:8,sources:[{batch:1,line:1,qty:3},{batch:2,line:2,qty:5}]}};
  expect(recoveredOpeningQuantity(m,"แพ็ค")).toBe(8);
  expect(recoveredOpeningQuantity(m,"ถุง")).toBeNull();
  expect(recoveredOpeningQuantity({}, "แพ็ค")).toBeNull();
  for(const patch of [{counted_quantity:9},{counted_quantity:0},{counted_quantity:"8"},{sources:[]},{sources:[{qty:8.5}]},{sources:[{qty:-1},{qty:9}]}])expect(recoveredOpeningQuantity({catalog_count_source:{...m.catalog_count_source,...patch}},"แพ็ค")).toBeNull();
 });
 it("bounds bulk requests, rejects duplicate products or request IDs and browser actor fields",()=>{
  const row={productId,requestId,expectedUpdatedAt:base.expectedUpdatedAt,sellUnit:base.sellUnit,quantity:8,evidence:base.evidence};
  const second={...row,productId:"00000000-0000-4000-8000-000000000042",requestId:"00000000-0000-4000-8000-000000000098"};
  const bulk={operation:"bulk_open",branchId,rows:[row,second]};
  expect(parseRwQuantityOnlyBulk(bulk)).toEqual({branchId,rows:[row,second]});
  for(const rows of [[],[row,row],[row,{...second,requestId}],[{...row,actorId:productId}],Array(26).fill(row)])expect(()=>parseRwQuantityOnlyBulk({...bulk,rows})).toThrow();
  expect(()=>parseRwQuantityOnlyBulk({...bulk,tenantId:productId})).toThrow();
 });
 it("binds integration to explicit default-off scope and never uses a browser actor",()=>{
  const read=(p:string)=>readFileSync(new URL("../../src/"+p,import.meta.url),"utf8");
  const route=read("app/api/backoffice/rw-live-branch-stock/quantity-only/route.ts");
  expect(route).toContain('process.env.RW_QUANTITY_ONLY_OPENING_ENABLED!=="true"');
  expect(route).toContain('["owner","manager"].includes(a.branchRole');
  expect(route).toContain('getCustomPosStockUiMode(a.tenantId,{strictWrite:true})');
  expect(route).toContain('c.branchId!==common.p_branch');
  expect(route).toContain('p_approver:common.p_actor');
  expect(route).toContain('recoveredOpeningQuantity(item.data.metadata,c.sellUnit)!==c.quantity');
  const page=read("app/preview/pos/stock/page.tsx");
  expect(page).toContain('rwBranchStockEnabled&&process.env.RW_QUANTITY_ONLY_OPENING_ENABLED==="true"');
  expect(page).toContain('rwQuantityOnlyOpeningEnabled&&!rwDataWarning&&selectedBranchId===scope.session.branch_id');
  const ui=read("components/pos-preview/rw-quantity-only-opening.tsx");
  expect(ui).toContain("pending.current=command");
  expect(ui).toContain("Retry identical request");
 });
});

describe("pending valuation report boundary",()=>{
 it("checks the selected tenant and branch before profitability RPC, regardless of rollout flag",()=>{
  const source=readFileSync(new URL("../../src/app/api/backoffice/rw-sales-preview/route.ts",import.meta.url),"utf8");
  expect(source).toContain('.eq("tenant_id",t).eq("branch_id",b).eq("metadata->>rw_opening_valuation_status","pending_cost")');
  expect(source).toContain('if(pending.error||typeof pending.count!=="number")');
  expect(source).toContain('if(pending.count>0)throw new BoundaryError("RW_OPENING_VALUATION_INCOMPLETE",409)');
  expect(source.match(/await requireCompleteOpeningValuation\(db,t,b\);/g)).toHaveLength(2);
 });
});
