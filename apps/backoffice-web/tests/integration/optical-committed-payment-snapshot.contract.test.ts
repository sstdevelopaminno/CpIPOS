import {readFileSync} from "node:fs";
import {resolve} from "node:path";
import {describe,expect,it} from "vitest";

const read=(path:string)=>readFileSync(resolve(process.cwd(),"src",path),"utf8");
describe("CUSTOM Optical committed payment snapshot boundary",()=>{
  it("retains the locked shared checkout and preserves native Optical payment totals",()=>{
    const main=read("app/api/pos/payments/route.ts");
    const native=read("app/api/pos/orders/[orderId]/pay/route.ts");
    expect(main).toContain('payment_completed_at: new Date().toISOString()');
    expect(main).not.toContain('opticalAtomicCommitted');
    expect(native).toContain('if (!(isOptical && paymentResult?.duplicate_request === true))');
    const nativeOptical=native.slice(native.indexOf('.update(isOptical ? {'),native.indexOf('} : {\n        paid_total:'));
    expect(nativeOptical).toContain('cash_received');
    expect(nativeOptical).not.toContain('paid_total');
    expect(nativeOptical).not.toContain('payment_completed_at');
    expect(native).toContain('payment_completed_at: completedAt');
  });
  it("requires the installed database fence before any Optical daily close",()=>{
    const close=read("app/api/pos/shifts/close/route.ts");
    expect(close).toContain('supabase.rpc("optical_atomic_settlement_ready_v1")');
    expect(close).toContain('readiness.error||readiness.data!==true');
  });
});
