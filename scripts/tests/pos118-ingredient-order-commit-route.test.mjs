import test from "node:test";
import assert from "node:assert/strict";
import {readFileSync} from "node:fs";
import {stripTypeScriptTypes} from "node:module";
import {POS118_INGREDIENT_SCOPE,POS118_NOODLE_IDS,POS118_NOODLE_PRODUCT_IDS} from "../../apps/backoffice-web/src/lib/pos/pos118-ingredient-rate-policy.ts";

// Execute the actual draft HTTP route against deterministic synthetic adapters.
// No DB connection, application token, merchant data or network is used.
const id=n=>"00000000-0000-4000-8000-"+String(n).padStart(12,"0");
const session={...POS118_INGREDIENT_SCOPE,id:id(22),user_id:id(3),role:"staff",status:"active",shift_id:id(21)};
const key="pos118-portions-"+id(51);
const body={tableId:id(30),orderId:null,expectedRevision:0,discountSatang:0,claimedGrandTotalSatang:15000,items:[
  {lineId:id(41),productId:POS118_NOODLE_PRODUCT_IDS[3],quantity:1,claimedUnitPriceSatang:8000,priceKind:"special",
   primaryIngredientId:POS118_NOODLE_IDS[1],selections:[{ingredientId:POS118_NOODLE_IDS[1],portions:2}],note:null},
  {lineId:id(42),productId:POS118_NOODLE_PRODUCT_IDS[0],quantity:1,claimedUnitPriceSatang:7000,priceKind:"special",
   primaryIngredientId:POS118_NOODLE_IDS[5],selections:[{ingredientId:POS118_NOODLE_IDS[5],portions:1}],note:null},
]};
const receipt={orderId:id(60),orderNo:"DIN-TEST",status:"queued",tableId:body.tableId,revision:1,totalAmount:150,
  subtotal:150,discountAmount:0,taxTotal:0,taxLines:[],createdAt:"2026-12-24T00:00:00Z",duplicateRequest:false};
const dataUrl=code=>"data:text/javascript;base64,"+Buffer.from(code).toString("base64");
const mockUrl=dataUrl(`
const state=()=>globalThis.__pos118RouteTestState;
function hit(name,...args){state().calls.push({name,args});}
export class FeatureGateError extends Error {}
export class PosGuardError extends Error {}
export function fail(code,message,status){return Response.json({code,message},{status});}
export function ok(data,status=200){return Response.json(data,{status});}
export async function requirePosSession(){hit("session");return {session:state().session};}
export function requirePermission(scope,permission){hit("permission",permission);if(state().denyPermission===permission){const e=new PosGuardError();e.code="forbidden";e.status=403;e.message="Forbidden";throw e;}}
export async function requireTenantFeature(...args){hit("feature",...args);}
export async function requireActiveShift(){hit("shift");return {shift:{id:state().shiftId}};}
export async function checkRwLegacyWriteFence(){hit("fence");return state().fence;}
export async function loadPosRuntimeDevicePolicyForSession(){hit("device");return {block_sales:state().blockSales};}
export function getDevicePolicyBlockMessage(){return "Blocked";}
export const POS_GUARDS={orderQueueHardLimit:120};
export function invalidatePosScopeRuntimeCaches(){hit("invalidate");}
export function invalidatePosSalesListCacheForScope(){hit("invalidateList");}
export async function queueMissingKitchenPrintJobsForOrder({orderId}){hit("print",orderId);}
export async function loadTaxSettings(){hit("tax");return state().tax;}
export function calculateTaxBreakdown(base,tax){hit("computeTax",base);return tax;}
export function getSupabaseServiceClient(){
  hit("db");
  return {
    async rpc(name,args){hit(name,args);const q=name.includes("recover")?state().recoveries:state().commits;
      if(!q.length)throw new Error("unexpected RPC");const result=q.shift();if(result instanceof Error)throw result;return result;},
    from(table){hit("queue",table);const q={select(){return q},eq(){return q},then(resolve){resolve({count:state().queueCount,error:null})}};return q;}
  };
}
`);
const policyUrl=new URL("../../apps/backoffice-web/src/lib/pos/pos118-ingredient-rate-policy.ts",import.meta.url).href;
const routePath=new URL("../../apps/backoffice-web/src/app/api/pos/ingredient-portions/commit/route.ts",import.meta.url);
const stripped=stripTypeScriptTypes(readFileSync(routePath,"utf8"));
const routeJs=stripped.replace(/from ["'](@\/[^"']+)["']/g,(_,specifier)=>
  "from "+JSON.stringify(specifier.endsWith("pos118-ingredient-rate-policy")?policyUrl:mockUrl));
const {POST}=await import(dataUrl(routeJs));
const oldAtomic=process.env.POS118_INGREDIENT_ATOMIC_ORDER_ENABLED;
const oldQuote=process.env.POS118_INGREDIENT_QUOTE_ENABLED;
const oldLifecycle=process.env.POS118_INGREDIENT_LIFECYCLE_ENABLED;
test.after(()=>{for(const [k,v] of [["POS118_INGREDIENT_ATOMIC_ORDER_ENABLED",oldAtomic],["POS118_INGREDIENT_QUOTE_ENABLED",oldQuote],["POS118_INGREDIENT_LIFECYCLE_ENABLED",oldLifecycle]]){if(v===undefined)delete process.env[k];else process.env[k]=v;}delete globalThis.__pos118RouteTestState;});
const success=data=>({data,error:null});
const failure=message=>({data:null,error:{message}});
function fixture(overrides={}){
  process.env.POS118_INGREDIENT_ATOMIC_ORDER_ENABLED="true";
  process.env.POS118_INGREDIENT_QUOTE_ENABLED="true";
  process.env.POS118_INGREDIENT_LIFECYCLE_ENABLED="true";
  return globalThis.__pos118RouteTestState={session:{...session},shiftId:session.shift_id,calls:[],recoveries:[success(null)],
    commits:[success(receipt)],queueCount:2,tax:{tax_total:0,grand_total:150,lines:[]},...overrides};
}
function request(payload=body,headers={}){
  return new Request("https://example.test/api/pos/ingredient-portions/commit",{method:"POST",
    headers:{origin:"https://example.test","content-type":"application/json","x-idempotency-key":key,...headers},
    body:JSON.stringify(payload)});
}
function count(s,name){return s.calls.filter(x=>x.name===name).length;}
const commitName="pos118_commit_portion_dine_in_v1", recoverName="pos118_recover_portion_dine_in_v1";

test("route closed by independent release flag, nonpilot device, origin, permission and shift",async()=>{
  let s=fixture();delete process.env.POS118_INGREDIENT_ATOMIC_ORDER_ENABLED;
  assert.equal((await POST(request())).status,403);assert.equal(s.calls.length,0);
  s=fixture();delete process.env.POS118_INGREDIENT_LIFECYCLE_ENABLED;
  assert.equal((await POST(request())).status,403);assert.equal(s.calls.length,0);
  s=fixture({session:{...session,device_code:"POS-119"}});assert.equal((await POST(request())).status,403);assert.equal(count(s,"db"),0);
  s=fixture();assert.equal((await POST(request(body,{origin:"https://other.test"}))).status,403);assert.equal(s.calls.length,0);
  s=fixture({denyPermission:"sale:create"});assert.equal((await POST(request())).status,403);assert.equal(count(s,"db"),0);
  s=fixture({shiftId:id(99)});assert.equal((await POST(request())).status,409);assert.equal(count(s,"db"),0);
});
test("150 THB new bill uses exactly one scoped atomic commit, then kitchen recovery",async()=>{
  const s=fixture();const res=await POST(request());assert.equal(res.status,201);
  const data=await res.json();assert.equal(data.total_amount,150);assert.equal(data.portion_revision,1);
  assert.equal(count(s,recoverName),1);assert.equal(count(s,commitName),1);assert.equal(count(s,"print"),1);
  const args=s.calls.find(x=>x.name===commitName).args[0];
  assert.equal(args.p_actor,session.user_id);assert.equal(args.p_shift_id,session.shift_id);
  assert.equal(args.p_tenant_id,session.tenant_id);assert.equal(args.p_request_id,key);
  assert.equal(args.p_subtotal,150);assert.deepEqual(args.p_items,body.items);
  assert.ok(s.calls.findIndex(x=>x.name===commitName)<s.calls.findIndex(x=>x.name==="print"));
});
test("existing receipt recovered before queue, tax or print even if current tax has changed",async()=>{
  const s=fixture({recoveries:[success({...receipt,duplicateRequest:true})],tax:{tax_total:20,grand_total:170,lines:[{amount:20}]}});
  const res=await POST(request());assert.equal(res.status,200);assert.equal((await res.json()).duplicate_request,true);
  for(const name of ["queue","tax",commitName,"print"])assert.equal(count(s,name),0);
});
test("ambiguous or malformed commit response recovers original receipt without second mutation",async()=>{
  for(const commit of [failure("connection timeout"),new Error("transport exception"),success({orderId:id(999)})]){
    const s=fixture({recoveries:[success(null),success({...receipt,duplicateRequest:true})],commits:[commit]});
    const res=await POST(request());assert.equal(res.status,200);
    assert.equal((await res.json()).duplicate_request,true);
    assert.equal(count(s,commitName),1);assert.equal(count(s,recoverName),2);assert.equal(count(s,"print"),0);
  }
});
test("failed recovery, changed tax, overloaded queue and malformed caller input stay fail-closed",async()=>{
  let s=fixture({recoveries:[failure("gateway down")]});assert.equal((await POST(request())).status,503);assert.equal(count(s,commitName),0);
  s=fixture({recoveries:[success(null),success(null)],tax:{tax_total:7,grand_total:157,lines:[{amount:7}]}});
  assert.equal((await POST(request())).status,409);assert.equal(count(s,commitName),0);
  s=fixture({recoveries:[success(null),success(null)],queueCount:120});assert.equal((await POST(request())).status,429);assert.equal(count(s,commitName),0);
  s=fixture();assert.equal((await POST(request({...body,tenantId:"spoof"}))).status,422);assert.equal(count(s,"db"),0);
});
test("stock rejection is not a partial sale or a legacy fallback; unknown response stays same-key retry",async()=>{
  let s=fixture({recoveries:[success(null),success(null)],commits:[failure("INSUFFICIENT_STOCK:fixture-id")]});
  let res=await POST(request());assert.equal(res.status,409);assert.equal((await res.json()).code,"ingredient_stock_unavailable");
  assert.equal(count(s,commitName),1);assert.equal(count(s,"print"),0);
  s=fixture({recoveries:[success(null),success(null)],commits:[failure("connection timeout")]});
  res=await POST(request());assert.equal(res.status,503);assert.match((await res.json()).message,/same request ID/);
  assert.equal(count(s,commitName),1);assert.equal(count(s,"print"),0);
});
