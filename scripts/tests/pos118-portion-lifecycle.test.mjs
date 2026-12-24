import test from "node:test";
import assert from "node:assert/strict";
import {readFileSync} from "node:fs";
import {stripTypeScriptTypes} from "node:module";
import {POS118_INGREDIENT_SCOPE,buildPos118TerminalRpcArgs,pos118TerminalRevision,pos118TerminalKey,parsePos118CashReceipt} from "../../apps/backoffice-web/src/lib/pos/pos118-ingredient-rate-policy.ts";
import {persistPortionTerminalRequest,portionTerminalStorageKey} from "../../apps/backoffice-web/src/lib/pos/pos118-portion-cart.ts";
const id=n=>"00000000-0000-4000-8000-"+String(n).padStart(12,"0");
const session={...POS118_INGREDIENT_SCOPE,id:id(22),user_id:id(3),role:"staff",status:"active",shift_id:id(21)};
const order=id(60),table=id(30),approval=id(61),key=pos118TerminalKey(order,1);
const tender={order_id:order,portion_revision:1,payment_lines:[{method:"cash",amount:82.5}],cash_received:100};
const cashReceipt={id:order,table_id:table,status:"completed",order_status:"completed",total_paid:82.5,payment_group_id:key,table_cleanup_ok:true,duplicate_request:true};
const cancelReceipt={id:order,table_id:table,status:"cancelled",table_released:true,restored_quantity:2,duplicate_request:true};
const arg={action:"cash",orderId:order,revision:1,requestId:key,total:82.5,cash:100};

test("strict original revision and satang; no scope, amount, key or receipt forgery",()=>{
  const a=buildPos118TerminalRpcArgs(session,1,arg,"true");
  assert.equal(a.p_total_satang,8250);assert.equal(a.p_cash_satang,10000);assert.equal(a.p_actor,session.user_id);
  assert.equal(pos118TerminalRevision({pos118_portion_revision:1}),1);
  assert.equal(pos118TerminalRevision({}),null);
  assert.throws(()=>pos118TerminalRevision({pos118_portion_revision:"1"}));
  assert.throws(()=>buildPos118TerminalRpcArgs({...session,device_id:id(99)},1,arg,"true"));
  for(const changes of [{revision:2},{requestId:"random"},{cash:82.49},{total:82.501},{total:"82.5"}])
    assert.throws(()=>buildPos118TerminalRpcArgs(session,1,{...arg,...changes},"true"));
  assert.equal(parsePos118CashReceipt(cashReceipt,a,table).status,"completed");
  assert.throws(()=>parsePos118CashReceipt({...cashReceipt,table_id:id(99)},a,table));
  assert.throws(()=>parsePos118CashReceipt({...cashReceipt,total_paid:80},a,table));
});
test("durable journal refuses different tender or cancel while original cash result uncertain",()=>{
  const saved=new Map(),storage={getItem:k=>saved.get(k)??null,setItem:(k,v)=>saved.set(k,v)};
  const original=persistPortionTerminalRequest(storage,order,1,"cash",tender);
  assert.equal(original.storageKey,portionTerminalStorageKey(order,1));
  assert.deepEqual(persistPortionTerminalRequest(storage,order,1,"cash",tender),original);
  assert.throws(()=>persistPortionTerminalRequest(storage,order,1,"cash",{...tender,cash_received:90}));
  assert.throws(()=>persistPortionTerminalRequest(storage,order,1,"cancel",{cancellation_approval_id:approval}));
  assert.equal(saved.get(original.storageKey),original.serialized);
});
const dataUrl=code=>"data:text/javascript;base64,"+Buffer.from(code).toString("base64");
const policyUrl=new URL("../../apps/backoffice-web/src/lib/pos/pos118-ingredient-rate-policy.ts",import.meta.url).href;
const mock=dataUrl(`
const s=()=>globalThis.__terminalFixture;
function hit(name,args){s().calls.push({name,args});}
export const POS_GUARDS={};
export function fail(code,message,status){return Response.json({error:{code,message}},{status});}
export function ok(data){return Response.json({data});}
export function after(){hit("after");}
export async function getCurrentLanguage(){return "th";}
export async function requirePosSession(){return {session:s().session,user:{full_name:"Synthetic"}};}
export function requirePermission(_,p){hit("permission",p);if(s().deny===p)throw Error("PORTION_SCOPE_FORBIDDEN");}
export async function requireActiveShift(){return {shift:{id:s().shiftId}};}
export async function getPosApiAuthContext(){return s().auth;}
export async function checkRwLegacyWriteFence(){return null;}
export async function loadPosRuntimeDevicePolicyForSession(){return {block_sales:false};}
export function getDevicePolicyBlockMessage(){return "blocked";}
export function hasUnreleasedRwCheckout(){return false;}
export function summarizePosTender(lines,received){return {hasCash:true,hasBankTransfer:false,cashDue:lines[0].amount,cashReceivedAmount:received,changeAmount:received-lines[0].amount};}
export async function executeCompletePosPaymentTransaction(){hit("legacyPayment");throw Error("legacy forbidden");}
export function invalidatePosScopeRuntimeCaches(){hit("invalidate");}
export function invalidatePosSalesListCacheForScope(){hit("invalidateList");}
export async function appendAuditLog(){hit("audit");}
export function appendPosDeadLetter(){}
export async function prepareRoutedSalesReceiptContext(){throw Error("no print in replay");}
export async function queueRoutedSalesReceipt(){throw Error("no print in replay");}
export async function openCashDrawerController(){throw Error("no drawer in replay");}
export function filterBillingDocumentItems(){return [];}
export async function dispatchOrderToKitchen(args){hit("dispatch",args);return {ok:true,queuedPrintJobCount:0};}
export function getRoutedSupabaseServiceClient(){return getSupabaseServiceClient();}
export function getSupabaseServiceClient(){return {
  rpc:async(name,args)=>{hit(name,args);if(name!=="pos118_close_portion_bill_v1")throw Error("unexpected legacy RPC");return s().reply;},
  from(table){hit("from",table);const q={select(){return q},eq(){return q},limit(){return q},
    async maybeSingle(){return {data:table==="orders"?s().row:table==="kitchen_tickets"?{id:"synthetic"}:null,error:null};},
    update(){hit("legacyUpdate",table);throw Error("legacy update forbidden");}};return q;}
};}
`);
async function route(path){
 const text=stripTypeScriptTypes(readFileSync(new URL(path,import.meta.url),"utf8"));
 return (await import(dataUrl(text.replace(/from ["']([^"']+)["']/g,(_,spec)=>"from "+JSON.stringify(spec.endsWith("pos118-ingredient-rate-policy")?policyUrl:mock))))).POST;
}
const pay=await route("../../apps/backoffice-web/src/app/api/pos/payments/route.ts");
const cancel=await route("../../apps/backoffice-web/src/app/api/pos/orders/[orderId]/cancel/route.ts");
const old=process.env.POS118_INGREDIENT_LIFECYCLE_ENABLED;
test.after(()=>{if(old===undefined)delete process.env.POS118_INGREDIENT_LIFECYCLE_ENABLED;else process.env.POS118_INGREDIENT_LIFECYCLE_ENABLED=old;delete globalThis.__terminalFixture;});
function fixture(reply={data:cashReceipt,error:null}){
 process.env.POS118_INGREDIENT_LIFECYCLE_ENABLED="true";
 return globalThis.__terminalFixture={session:{...session},shiftId:session.shift_id,auth:{tenantId:session.tenant_id,branchId:session.branch_id,userId:session.user_id},
   row:{id:order,order_type:"dine_in",table_id:table,metadata:{pos118_portion_revision:1}},reply,calls:[]};
}
function req(body,headers={}){return new Request("https://example.test/api/pos/payments",{method:"POST",headers:{"content-type":"application/json",origin:"https://example.test","x-idempotency-key":key,...headers},body:JSON.stringify(body)});}
const ctx={params:Promise.resolve({orderId:order})};
const cancelBody={portion_revision:1,portion_total:82.5,cancellation_approval_id:approval,reason:"fixture"};
const rpc=s=>s.calls.filter(c=>c.name==="pos118_close_portion_bill_v1");
test("actual payment route validates and returns original scoped receipt; no legacy cleanup or write",async()=>{
 const s=fixture();const r=await pay(req(tender));assert.equal(r.status,200);assert.equal((await r.json()).data.total_paid,82.5);
 assert.equal(rpc(s).length,1);assert.equal(rpc(s)[0].args.p_request_id,key);
 assert.ok(!s.calls.some(c=>["legacyPayment","legacyUpdate","after"].includes(c.name)));
 assert.deepEqual(s.calls.filter(c=>c.name==="from").map(c=>c.args),["orders"]);
});
test("actual payment fails closed for nonpilot, bad origin, disabled flag, transfer, missing revision and RPC failure",async()=>{
 for(const setup of [
  s=>{s.session.device_id=id(99);},s=>{delete process.env.POS118_INGREDIENT_LIFECYCLE_ENABLED;},s=>{s.shiftId=id(99);}
 ]){
  const s=fixture();setup(s);assert.ok((await pay(req(tender))).status>=400);assert.equal(rpc(s).length,0);
 }
 for(const body of [{...tender,portion_revision:undefined},{...tender,payment_lines:[{method:"bank_transfer",amount:82.5}]},{...tender,cash_received:80}]) {
  const s=fixture();assert.ok((await pay(req(body))).status>=400);assert.equal(rpc(s).length,0);
 }
 let s=fixture();assert.equal((await pay(req(tender,{origin:"https://bad.test"}))).status,403);assert.equal(rpc(s).length,0);
 s=fixture({data:null,error:{message:"connection timeout"}});assert.equal((await pay(req(tender))).status,503);
 assert.ok(!s.calls.some(c=>c.name==="legacyPayment"||c.name==="legacyUpdate"));
});
test("actual cancel route recovers original targeted PIN result without checking expired PIN outside transaction",async()=>{
 let s=fixture({data:cancelReceipt,error:null});let r=await cancel(req(cancelBody),ctx);assert.equal(r.status,200);assert.equal(rpc(s).length,1);
 assert.equal(rpc(s)[0].args.p_approval_id,approval);assert.equal(rpc(s)[0].args.p_action,"cancel");
 assert.ok(!s.calls.some(c=>c.name==="legacyUpdate"||c.args==="manager_pin_approvals"||c.name==="dispatch"));
 s=fixture({data:null,error:{message:"CANCELLATION_APPROVAL_INVALID"}});assert.equal((await cancel(req(cancelBody),ctx)).status,403);
 s=fixture();s.session.device_code="POS-119";assert.equal((await cancel(req(cancelBody),ctx)).status,403);assert.equal(rpc(s).length,0);
});

test("fresh enrolled cancel dispatches the canonical kitchen event from the exact POS session",async()=>{
 const s=fixture({data:{...cancelReceipt,duplicate_request:false},error:null});
 const r=await cancel(req(cancelBody),ctx);assert.equal(r.status,200);
 const calls=s.calls.filter(c=>c.name==="dispatch");assert.equal(calls.length,1);
 assert.equal(calls[0].args.eventKey,`order:${order}:cancel`);
 assert.equal(calls[0].args.session.device_id,session.device_id);
 assert.equal(calls[0].args.session.id,session.id);
 assert.equal(calls[0].args.action,"cancel");
});
