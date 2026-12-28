import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { getPos118KitchenPrintStatus, POS118_PRINT_SCOPE } from "../../apps/backoffice-web/src/lib/printing/pos118-checkout-print-status.ts";

const read = p => readFileSync(new URL("../../" + p, import.meta.url), "utf8");
const sales=read("apps/backoffice-web/src/components/pos/pos-sales-module.tsx");
const route=read("apps/backoffice-web/src/app/api/pos/checkout-print-status/route.ts");
const modal=read("apps/backoffice-web/src/components/pos/pos-payment-modals.tsx");
const ui=read("apps/backoffice-web/src/components/pos/pos118-checkout-print-progress.tsx");
const job=(id,ticket,status,copy_count=1,printer_id=POS118_PRINT_SCOPE.printer_id)=>({id,kitchen_ticket_id:ticket,status,copy_count,printer_id});

test("kitchen snapshot never combines copy counts or hides a missing ticket",()=>{
  assert.equal(getPos118KitchenPrintStatus([],[]),"waiting");
  assert.equal(getPos118KitchenPrintStatus(["A","B"],[job("1","A","printed")]),"waiting");
  assert.equal(getPos118KitchenPrintStatus(["A","B"],[job("1","A","printed",2),job("2","B","printed")]),"waiting");
  assert.equal(getPos118KitchenPrintStatus(["A","B"],[job("1","A","printed"),job("2","B","retrying")]),"pending");
  assert.equal(getPos118KitchenPrintStatus(["A","B"],[job("1","A","printed"),job("2","B","printing")]),"printing");
  assert.equal(getPos118KitchenPrintStatus(["A","B"],[job("1","A","printed"),job("2","B","failed")]),"failed");
  assert.equal(getPos118KitchenPrintStatus(["A","B"],[job("1","A","printed"),job("2","B","printed")]),"sent");
  assert.equal(getPos118KitchenPrintStatus(["A"],[job("1","A","printed",1,"foreign")]),"unknown");
  assert.equal(getPos118KitchenPrintStatus(["A"],[job("1","B","printed")]),"unknown");
  assert.equal(getPos118KitchenPrintStatus(Array.from({length:9},(_,i)=>String(i)),[]),"unknown");
});
test("kitchen observation is exact-device current-shift order-level GET only",()=>{
  const kitchen=route.slice(route.indexOf('if (document === "kitchen")'),route.indexOf('if (!POS118_UUID.test(orderId) || (document !== "receipt"'));
  assert.ok(kitchen.length>0);
  assert.match(route,/session.device_id !== POS118_DEVICE_ID/);
  for (const key of ["tenant_id","branch_id","order_id","shift_id","printer_role","connection_type","metadata->>routing_runtime_device_code","metadata->>request_source"]) assert.ok(kitchen.includes('.eq("'+key+'"'),key);
  assert.match(kitchen,/\.eq\("order_type", "dine_in"\)/);
  assert.match(kitchen,/\.in\("printer_id", \[\.\.\.POS118_PRINT_PROFILE_IDS\]\)/);
  assert.match(kitchen,/kitchen_ticket_dispatch/);
  assert.match(kitchen,/private, no-store/);
  assert.doesNotMatch(kitchen,/\.insert\(|\.update\(|\.delete\(|\.rpc\(|payload_text|payload_json/);
  assert.match(sales,/usePos118CheckoutPrint\(pos118CheckoutPrintEnabled, "kitchen"\)/);
  assert.match(sales,/pos118KitchenPrint\.begin\(syncedOrder.id, syncedOrder.order_no\)/);
  assert.match(ui,/กรุณาตรวจใบครัวรอบล่าสุดและกระดาษจริง/);
  assert.doesNotMatch(ui,/method: "POST"|\/reprint/);
});
const start=sales.indexOf("  async function printPos118ManualReceipt(){");
const end=sales.indexOf("  const [cancelBillSubmitting",start);
assert.ok(start>=0 && end>start);
const fun=sales.slice(start,end);
const invoke=new Function("ctx","with(ctx) { "+fun+"; return printPos118ManualReceipt(); }");
function manualFixture(result, scoped=true){
  const mode={current:"manual"}, errors=[], wakes=[], starts=[], counts=[], lock={current:false};
  const ctx={pos118ManualKitchen:scoped,receiptSession:{order_id:"A",order_no:"T1"},receiptSaved:true,
    pos118ReceiptModeRef:mode,pos118ManualPrintLock:lock,receiptErrorRef:{current:null},
    setPos118ManualPrintBusy:()=>{},setReceiptError:e=>errors.push(e),setReceiptAutoPrinted:()=>{},
    updatePos118ReceiptMode:m=>{mode.current=m;},pos118ReceiptPrint:{begin:(...a)=>starts.push(a)},
    wakeNativePrintAgent:()=>wakes.push(1),window:{dispatchEvent:()=>{}},
    fetch:async(url,options)=>{counts.push([url,options]);if(result instanceof Error)throw result;return {
      status:result.status,ok:result.status===200,json:async()=>result.body};}
  };
  return {ctx,mode,errors,wakes,starts,counts,lock};
}
test("explicit pre-claim 503 allows manual retry; ambiguous failure locks mode as unavailable",async()=>{
  let f=manualFixture({status:503,body:{error:{code:"receipt_preflight_failed",message:"offline"}}});
  await invoke(f.ctx);
  assert.equal(f.mode.current,"manual");
  assert.equal(f.errors.at(-1),"offline");
  assert.equal(f.counts.length,1);
  assert.equal(f.starts.length,0);
  f=manualFixture(new Error("timeout"));
  await invoke(f.ctx);
  assert.equal(f.mode.current,"unavailable");
  await invoke(f.ctx);
  assert.equal(f.counts.length,1);
  assert.equal(f.wakes.length,0);
});
test("one successful manual claim wakes existing native queue; no second submit",async()=>{
  let f=manualFixture({status:200,body:{data:{queued:true}}});
  await invoke(f.ctx);
  await invoke(f.ctx);
  assert.equal(f.mode.current,"automatic");
  assert.equal(f.counts.length,1);
  assert.deepEqual(f.starts,[["A","T1"]]);
  assert.equal(f.wakes.length,1);
  assert.equal(f.lock.current,false);
  f=manualFixture({status:200,body:{data:{queued:true}}},false);
  await invoke(f.ctx);
  assert.equal(f.counts.length,0);
});
test("confirmed payment modal can close while print is observed; pending manual claim cannot close",()=>{
  assert.match(sales,/if \(pos118ManualKitchen && pos118ManualPrintLock.current\) return;/);
  assert.match(sales,/receipt_mode\?\?\(pos118ManualKitchen \? "unavailable" : null\)/);
  assert.match(sales,/pos118ManualKitchen && pos118ReceiptModeRef.current === null\) updatePos118ReceiptMode\("unavailable"\)/);
  assert.match(modal,/disabled=\{pos118ManualPrintBusy \|\| \(receiptWaiting && !\(receiptSaved && pos118ReceiptMode !== null\)\)\}/);
});
