import assert from "node:assert/strict";
import test from "node:test";
import {readFileSync} from "node:fs";
import {cashConfirmation,fixedLine,newCash,newCreate,newReplacement,onCreated,parseRecovery,parseTakeawayCatalogResult,parseTakeawayProducts,quoteLine,readCashInput} from "../../apps/backoffice-web/src/lib/pos118/checkout-contract.ts";
const id=n=>"00000000-0000-0000-0000-"+String(n).padStart(12,"0");
const p={id:id(1),name:"ก๋วยเตี๋ยว",regular_satang:5000,special_satang:6000};
const fixed={id:id(2),name:"น้ำ",regular_satang:2500,special_satang:null};
const q={product_id:p.id,order_type:"takeaway",price_kind:"regular",quantity:2,policy_revision:5,unit_satang:9400,choices:[{ingredient_id:id(3),name:"เส้น",quantity:2}]};
test("configured and unconfigured lines use one exact request",()=>{
 const order=newCreate([quoteLine(p,q,id(4)),fixedLine(fixed,"regular",4,id(5))],id(6));
 assert.equal(order.expected_total_satang,28800);
 assert.equal(order.discount_satang,0);
 assert.equal(order.lines[0].policy_revision,5);assert.equal(order.lines[1].policy_revision,0);
 assert.deepEqual(parseRecovery(JSON.parse(JSON.stringify({kind:"create",request:order}))),{kind:"create",request:order});
 assert.throws(()=>quoteLine(fixed,q,id(4)));
 assert.throws(()=>fixedLine(fixed,"special",1,id(5)));
});
test("create replay never reopens completed/cancelled order as payable",()=>{
 const request=newCreate([fixedLine(fixed,"regular",1,id(5))],id(6));
 for(const status of ["completed","cancelled"])assert.equal(onCreated({order_id:id(7),status,total_satang:2500,duplicate_request:true},request).kind,"check_history");
 const ready=onCreated({order_id:id(7),status:"queued",total_satang:2500,duplicate_request:false},request);
 assert.equal(ready.kind,"ready");
 const pending={kind:"cash",request:newCash(ready,3000,id(8))};
 assert.deepEqual(parseRecovery(JSON.parse(JSON.stringify(pending))),pending);
 assert.throws(()=>newCash(ready,2499,id(8)));
 assert.throws(()=>parseRecovery({kind:"cash",request}));
});
test("cash input and confirmed receipt are exact, queue is not physical proof",()=>{
 assert.equal(readCashInput("300.50"),30050);
 for(const x of ["NaN","1e3","-1","10.123",""])assert.throws(()=>readCashInput(x));
 const req=newCash({kind:"ready",order_id:id(7),total_satang:2500},3000,id(8));
 const response={order_id:id(7),paid_satang:2500,duplicate_request:false,print_status:"deferred",receipt:{
  id:id(7),order_no:"SYNTH",paid_at_iso:"2026-12-21T12:00:00Z",total_amount:25,discount_amount:0,cash_received:30,change_amount:5,
  items:[{product_name:"น้ำ",quantity:1,unit_price:25,line_total:25,note:null}]
 }};
 assert.equal(cashConfirmation(response,req).change_satang,500);
 assert.equal(cashConfirmation({...response,duplicate_request:true,print_status:"check_existing"},req).print_status,"check_existing");
 assert.throws(()=>cashConfirmation({...response,print_status:"printed"},req));
 assert.throws(()=>cashConfirmation({...response,receipt:{...response.receipt,change_amount:null}},req));
 assert.throws(()=>cashConfirmation({...response,receipt:{...response.receipt,items:[{...response.receipt.items[0],line_total:1}]}},req));
});
test("bounded catalog rejects malformed duplicates, unsupported values",()=>{
 assert.deepEqual(parseTakeawayProducts([p,fixed]),[p,fixed]);
 assert.throws(()=>parseTakeawayProducts([p,p]));assert.throws(()=>parseTakeawayProducts([{...p,regular_satang:-1}]));
});
test("exclusive original page gate, no automatic resend, scope and dormant flags present",()=>{
 const read=p=>readFileSync(new URL("../../apps/backoffice-web/src/"+p,import.meta.url),"utf8");
 const page=read("app/preview/pos/page.tsx"),server=read("lib/pos118/takeaway-cashier-server.ts"),client=read("components/pos-preview/pos118-takeaway-checkout.tsx"),api=read("app/api/pos/pos118-checkout/route.ts");
 for(const s of ["pos118ExclusiveTakeawayCandidateEnabled() && isPos118TakeawayTarget(posMenuScope)","loadPos118TakeawayCashier(posMenuScope)","Pos118TakeawayCheckout"])assert.ok(page.includes(s),s);
 for(const s of ["target.tenant_id","target.branch_id","target.device_id","target.device_code","requireTenantFeature","loadPosRuntimeDevicePolicyForSession","pos118_takeaway_catalog_v1","receipts:view","POS118_EXCLUSIVE_TAKEAWAY_ENABLED"])assert.ok(server.includes(s),s);
 for(const s of ["save(pending);","sessionStorage.setItem","inFlight.current","cashConfirmation","ตรวจสอบด้วยคำขอเดิม"])assert.ok(client.includes(s),s);
 assert.ok(api.includes("POS118_EXCLUSIVE_TAKEAWAY_ENABLED"));assert.ok(api.includes("discount_not_released"));
});
test("definitively rejected create can be requoted; unknown retry conflict stays locked",()=>{
 const read=p=>readFileSync(new URL("../../apps/backoffice-web/src/"+p,import.meta.url),"utf8");
 const api=read("app/api/pos/pos118-checkout/route.ts"),client=read("components/pos-preview/pos118-takeaway-checkout.tsx");
 const match=api.match(/const requote=\[([^\]]+)\]/);
 assert.ok(match);assert.ok(match[1].includes("POS118_PRICE_CHANGED"));assert.ok(!match[1].includes("POS118_ORDER_RETRY_CONFLICT"));
 assert.ok(client.includes('r.status===409&&body?.error?.code==="pos118_create_requote"'));
 assert.ok(client.includes("setStaleIds(stale.map"));assert.ok(client.includes("staleIds.length>0"));
});
test("confirmed checkout survives reload with the exact immutable cash request",()=>{
 const request=newCash({kind:"ready",order_id:id(7),total_satang:2500},3000,id(8));
 const confirmed={kind:"confirmed",request};
 assert.deepEqual(parseRecovery(JSON.parse(JSON.stringify(confirmed))),confirmed);
 assert.throws(()=>parseRecovery({kind:"confirmed",request:newCreate([fixedLine(fixed,"regular",1,id(5))],id(6))}));
 assert.throws(()=>parseRecovery({kind:"confirmed",request,receipt:{}}));
 const client=readFileSync(new URL("../../apps/backoffice-web/src/components/pos-preview/pos118-takeaway-checkout.tsx",import.meta.url),"utf8");
 assert.ok(client.includes('save({kind:"confirmed",request:pending.request})'));
 assert.ok(client.includes('onClick={()=>void execute(recovery.kind==="confirmed"?{kind:"cash",request:recovery.request}:{kind:"transfer",request:recovery.request})}'));
 assert.ok(client.includes('ตรวจสอบใบเสร็จเดิม (ไม่รับเงินซ้ำ)'));
 assert.ok(client.includes('if((recovery?.kind!=="confirmed"&&recovery?.kind!=="transfer_confirmed")||!receipt||busy'));
 const hydration=client.slice(client.indexOf("useEffect(()=>"),client.indexOf("function save("));
 assert.ok(!hydration.includes("execute("));
 assert.ok(!hydration.includes("fetch("));
});

test("unpaid replacement stores the original and does not reopen paid/replaced history",()=>{
 const cart=[fixedLine(fixed,"regular",1,id(5))],create=newCreate(cart,id(6));
 const original=onCreated({order_id:id(7),status:"queued",total_satang:2500,duplicate_request:false},create);
 const request=newReplacement(original,[fixedLine(fixed,"regular",2,id(5))],id(8));
 const pending={kind:"replace",request,original};
 assert.deepEqual(parseRecovery(JSON.parse(JSON.stringify(pending))),pending);
 assert.throws(()=>parseRecovery({...pending,original:{...original,order_id:id(99)}}));
 assert.throws(()=>parseRecovery({...pending,original:pending}));
 const result={original_order_id:id(7),order_id:id(9),status:"queued",total_satang:5000,duplicate_request:false};
 const ready=onCreated(result,request);
 assert.equal(ready.kind,"ready");assert.equal(ready.order_id,id(9));assert.deepEqual(parseRecovery(ready),ready);
 for(const status of ["completed","cancelled"])assert.equal(onCreated({...result,status,duplicate_request:true},request).kind,"check_history");
 const client=readFileSync(new URL("../../apps/backoffice-web/src/components/pos-preview/pos118-takeaway-checkout.tsx",import.meta.url),"utf8");
 for(const v of ["catalogAvailable&&canRevise&&!directFoodCandidate&&!directReady&&recovery.source","save(pending.original);loadEditCart(pending.request.lines)","staleIds.length>0","newReplacement(recovery,cart","(!editing||!catalogAvailable)&&recovery?.kind"])assert.ok(client.includes(v),v);
});

test("only a scoped unsupported catalog keeps immutable recovery mounted; all other catalog failures fail closed",()=>{
 assert.equal(parseTakeawayCatalogResult({data:null,error:{code:"P0001",message:"POS118_CATALOG_UNSUPPORTED"}}),null);
 assert.deepEqual(parseTakeawayCatalogResult({data:[p,fixed],error:null}),[p,fixed]);
 for(const error of [
  {code:"42501",message:"POS118_CATALOG_SCOPE_DENIED"},
  {code:"42501",message:"POS118_CATALOG_UNSUPPORTED"},
  {code:"P0001",message:"POS118_CATALOG_UNSUPPORTED_EXTRA"},
  {message:"POS118_CATALOG_UNSUPPORTED"},
  {code:"57014",message:"timeout"}
 ])assert.throws(()=>parseTakeawayCatalogResult({data:null,error}));
 assert.throws(()=>parseTakeawayCatalogResult({data:[],error:null}));
 assert.throws(()=>parseTakeawayCatalogResult({data:[p,p],error:null}));
 const read=p=>readFileSync(new URL("../../apps/backoffice-web/src/"+p,import.meta.url),"utf8");
 const server=read("lib/pos118/takeaway-cashier-server.ts"),ui=read("components/pos-preview/pos118-takeaway-checkout.tsx");
 assert.match(server,/products:products\?\?\[\],catalogAvailable/);
 assert.match(server,/catalogAvailable&&dineInCandidate\?await client.rpc/);
 assert.ok(server.indexOf("requirePermission(scope,")<server.indexOf("const products=await readPos118TakeawayCatalog(s.id)"));
 assert.ok(ui.includes("catalogAvailable&&!blocked&&hydrated&&(!recovery"));
 assert.ok(ui.includes("(!editing||!catalogAvailable)&&recovery?.kind"));
 assert.ok(ui.includes("catalogAvailable&&canRevise&&!directFoodCandidate"));
 assert.ok(ui.includes('canRecover&&canRevise&&hydrated&&!blocked&&!recovery'));
 assert.ok(ui.includes('canRefund&&hydrated&&!blocked&&!recovery'));
 assert.ok(ui.includes('onClick={()=>void execute(recovery,recovery.kind==="direct_void"?managerPin:undefined)}'));
});
