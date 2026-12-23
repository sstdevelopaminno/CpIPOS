import assert from "node:assert/strict";
import test from "node:test";
import {readFileSync} from "node:fs";
import {POS118_INGREDIENT_PRICE_SCOPE as target,pos118LegacySalesWriteBlocked} from "../../apps/backoffice-web/src/lib/pos118/ingredient-price-scope.ts";
const read=p=>readFileSync(new URL("../../apps/backoffice-web/src/"+p,import.meta.url),"utf8");
test("legacy writes denied only for exact authenticated POS118 and master enabled",()=>{
 assert.equal(pos118LegacySalesWriteBlocked(target,true),true);
 assert.equal(pos118LegacySalesWriteBlocked(target,false),false);
 for(const [key,value] of Object.entries(target)){
  assert.equal(pos118LegacySalesWriteBlocked({...target,[key]:value+"-wrong"},true),false,key);
  assert.equal(pos118LegacySalesWriteBlocked({...target,[key]:null},true),false,key);
 }
 const server=read("lib/pos118/legacy-sales-fence.ts");
 assert.ok(server.includes('process.env.POS118_EXCLUSIVE_TAKEAWAY_ENABLED === "true"'));
 assert.ok(!server.includes("POS118_ORDER_TX_ENABLED")); // partial rollout must not allow fallback
 assert.ok(server.includes("PosGuardError"));
});
test("direct create/payment and ancillary mutation routes fence before writes; read-only methods unchanged",()=>{
 for(const p of ["orders/route.ts","orders/[orderId]/pay/route.ts","sales/route.ts","payments/route.ts","payments/inet/qr/route.ts","sales/clear-dine-in/route.ts","shifts/clear-open-bills/route.ts","payment-notice/route.ts"]){
  const s=read("app/api/pos/"+p),start=s.indexOf("export async function POST");
  assert.ok(start>=0,p);
  const guard=s.indexOf("assertPos118LegacySalesWriteAllowed(scope.session);",start);
  assert.ok(guard>start,p);
  const before=s.slice(start,guard);
  assert.ok(!/\.rpc\(|\.insert\(|\.update\(|\.delete\(|\.upsert\(/.test(before),p);
  assert.ok(!s.slice(0,start).includes("assertPos118LegacySalesWriteAllowed(scope.session);"),p);
  assert.ok(s.slice(guard).includes("if (pos118Fence) return pos118Fence;"),p);
 }
});
test("authenticated alternate write entrypoints opt into a no-fallback guard",()=>{
 for(const p of ["orders/[orderId]/cancel/route.ts","orders/[orderId]/item-ingredient-deduct/route.ts","orders/[orderId]/kitchen-dispatch/route.ts","payments/slip-verify/route.ts","tables/[tableId]/cancel-empty-bill/route.ts","tables/[tableId]/move-bill/route.ts","tables/[tableId]/payment-lock/route.ts","tables/[tableId]/qr-order/route.ts","tables/[tableId]/qr-orders/route.ts"]){
  const s=read("app/api/pos/"+p),start=s.indexOf("export async function POST");
  assert.ok(s.slice(start).includes("getPosApiAuthContext({ legacySalesWrite: true,"),p);
  assert.ok(!s.slice(0,start).includes("legacySalesWrite: true"),p);
  assert.ok(s.slice(start).includes("if (pos118Fence) return pos118Fence;"),p);
 }
 const auth=read("lib/pos-api-auth.ts");
 assert.ok(auth.includes("if (legacySalesWrite) assertPos118LegacySalesWriteAllowed(scope.session);"));
 assert.ok(auth.includes("if (legacySalesWrite || permissions.length > 0)"));
 const open=auth.slice(auth.indexOf("export async function getPosTableCashierOpenAuthContext"));
 assert.ok(open.includes("assertPos118LegacySalesWriteAllowed(scope.session);"));
 const checkout=read("app/api/pos/pos118-checkout/route.ts");
 assert.ok(!checkout.includes("assertPos118LegacySalesWriteAllowed")); // new canonical endpoint stays available
});
test("sales list edits/deletes cannot use the legacy mutation route on exclusive POS118",()=>{
 const s=read("app/api/pos/sales-list/route.ts");
 const patch=s.indexOf("export async function PATCH"),del=s.indexOf("export async function DELETE");
 assert.ok(patch>0&&del>patch);
 assert.ok(!s.slice(0,patch).includes("legacySalesWrite: true"));
 for(const body of [s.slice(patch,del),s.slice(del)]){
  assert.ok(body.includes("getPosApiAuthContext({ legacySalesWrite: true,"));
  assert.ok(body.includes("if (pos118Fence) return pos118Fence;"));
  assert.ok(body.indexOf("getPosApiAuthContext")<body.indexOf("verifyApproval"));
 }
});
