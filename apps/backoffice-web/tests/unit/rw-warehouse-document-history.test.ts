import {describe,it,expect} from "vitest";
import {readFileSync} from "node:fs";
const read=(p:string)=>readFileSync(new URL("../../src/"+p,import.meta.url),"utf8");
describe("Unified RW warehouse document history boundaries",()=>{
 it("uses authenticated tenant and branch for read-only document queries",()=>{
  const s=read("app/api/backoffice/rw-live-warehouse/documents/route.ts");
  expect(s).toContain("export async function GET");
  expect(s).not.toContain("export async function POST");
  for(const marker of ['getPosApiAuthContext({requiredPermissions:["inventory:view"]})','requirePosApiFeature(a,"stock_management")','rw_require_live_actor_v1','rwLiveReadinessAllowed','gate.data?.stage!=="readiness"','eq("tenant_id",t).eq("branch_id",b)','eq("tenant_id",t).eq("destination_branch_id",b)','eq("tenant_id",t).in("order_id",ids)','eq("tenant_id",t).in("transfer_id",ids)','lines.count!==lines.data.length','private, no-store'])expect(s).toContain(marker);
  expect(s).not.toContain('.insert(');
  expect(s).not.toContain('.update(');
  expect(s).not.toContain('.delete(');
 });
 it("preserves write workspace state and uses verified per-PO GRN history",()=>{
  const workspace=read("components/pos-preview/rw-warehouse-live-workspace.tsx");
  const history=read("components/pos-preview/rw-warehouse-document-history.tsx");
  expect(workspace).toContain('key:"history"');
  expect(workspace).toContain('enabled:purchasing||transfer');
  expect(workspace).toContain('visited.procurement&&(master||purchasing||receipt)');
  expect(workspace).toContain('visited.transfer&&transfer');
  expect(history).toContain('RwReceiptHistory orderId={r.id}');
  expect(history).toContain('openWarehouseDocument');
  expect(history).toContain('c.abort()');
  expect(history).toContain('snapshot?.key===key');
 });
});
