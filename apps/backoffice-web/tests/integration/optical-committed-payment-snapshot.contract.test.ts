import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import { describe,expect,it } from "vitest";

const read=(path:string)=>readFileSync(resolve(process.cwd(),"src",path),"utf8");
describe("CUSTOM Optical committed payment snapshot boundary",()=>{
  it("keeps the database completion time and paid amount authoritative after the Optical RPC",()=>{
    const service=read("lib/services/pos-sales-service.ts");
    const main=read("app/api/pos/payments/route.ts");
    const native=read("app/api/pos/orders/[orderId]/pay/route.ts");
    expect(service).toContain('...(isOptical ? { optical_atomic_committed: true as const } : {})');
    expect(main).toContain('opticalAtomicCommitted && duplicatePaymentReplay');
    const mainOptical=main.slice(main.indexOf('.update(opticalAtomicCommitted'),main.indexOf(': { cash_received: receivedAmount, change_amount: changeAmount, payment_completed_at:'));
    expect(mainOptical).toContain('cash_received');
    expect(mainOptical).not.toContain('payment_completed_at');
    expect(native).toContain('if (!(isOptical && paymentResult?.duplicate_request === true))');
    const nativeOptical=native.slice(native.indexOf('.update(isOptical ? {'),native.indexOf('} : {\n        paid_total:'));
    expect(nativeOptical).toContain('cash_received');
    expect(nativeOptical).not.toContain('paid_total');
    expect(nativeOptical).not.toContain('payment_completed_at');
    expect(native).toContain('payment_completed_at: completedAt');
  });
});
