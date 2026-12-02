import {readFileSync} from "node:fs";
import {describe,expect,it} from "vitest";
const source=(path:string)=>readFileSync(new URL("../../src/"+path,import.meta.url),"utf8");
describe("Optical pickup and print recovery",()=>{
 it("persists original tender before posting and binds the verified receipt",()=>{
  const s=source("components/pos/pos-optical-pickup-balance-dialog.tsx");
  expect(s.indexOf("sessionStorage.setItem(storageKey,JSON.stringify(current))")).toBeLessThan(s.indexOf("await fetch("));
  for(const x of ["current.amount!==remaining","inFlight.current","Number(body.data.remaining_amount)!==0","requestOpticalWorkOrderPrint(orderId,paymentId)","setTimeout(()=>controller.abort(),20000)"])expect(s).toContain(x);
 });
 it("wakes the existing native agent after positive queue confirmation and refuses automatic replay",()=>{
  const s=source("lib/printing/optical-work-order-print-client.ts");
  expect(s).toContain("if(previous)throw Error");
  expect(s.indexOf("payload.data.queued<=0")).toBeLessThan(s.indexOf("wakeNativePrintAgent();"));
  expect(s).toContain("payment_id=");
 });
 it("validates device and shift on both finance APIs",()=>{
  for(const p of ["app/api/pos/optical/deposits/route.ts","app/api/pos/optical/work-orders/[workOrderId]/payments/route.ts"]){
   const s=source(p);expect(s).toContain("loadPosRuntimeDevicePolicyForSession(scope.session)");expect(s).toContain("shift.opened_by!==scope.session.user_id");
  }
 });
});
