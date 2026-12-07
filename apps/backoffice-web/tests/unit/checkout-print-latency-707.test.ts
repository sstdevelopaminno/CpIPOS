import {describe,expect,it,vi} from "vitest";
import {readFileSync} from "node:fs";
import {createPaymentNoticeQrLoader} from "@/lib/printing/payment-notice-qr-loader";
import {checkoutWakeBurstDeadline} from "@/lib/printing/checkout-print-wake-policy";

const read=(p:string)=>readFileSync(new URL("../../src/"+p,import.meta.url),"utf8");
describe("Issue 707 checkout print latency",()=>{
 it("shares the same in-flight QR read between prefetch and explicit print, without changing the image",async()=>{
  let finish!:(x:string)=>void;
  const load=vi.fn(()=>new Promise<string>(r=>{finish=r;}));
  const qr=createPaymentNoticeQrLoader(load);
  const first=qr("/qr/exact-order-1"),second=qr("/qr/exact-order-1");
  expect(first).toBe(second);
  await Promise.resolve();expect(load).toHaveBeenCalledTimes(1);
  finish("data:image/png;base64,AA==");
  expect(await second).toBe("data:image/png;base64,AA==");
  expect(await qr("/qr/exact-order-1")).toBe("data:image/png;base64,AA==");
  expect(load).toHaveBeenCalledTimes(1);
 });
 it("never substitutes a different URL; expires or rejects cached reads and bypasses network for data URI",async()=>{
  let now=0;
  const load=vi.fn(async(s:string)=>"data:image/png;base64,"+s);
  const qr=createPaymentNoticeQrLoader(load,()=>now);
  expect(await qr("first")).not.toBe(await qr("second"));
  now=60_001;await qr("first");expect(load).toHaveBeenCalledTimes(3);
  expect(await qr("data:image/png;base64,AA==")).toBe("data:image/png;base64,AA==");
  expect(load).toHaveBeenCalledTimes(3);
  const failure=vi.fn().mockRejectedValueOnce(Error("offline")).mockResolvedValueOnce("data:image/png;base64,AA==");
  const retry=createPaymentNoticeQrLoader(failure);
  await expect(retry("a")).rejects.toThrow("offline");
  expect(await retry("a")).toBe("data:image/png;base64,AA==");
  expect(failure).toHaveBeenCalledTimes(2);
 });
 it("allows one bounded post-claim wake only for an authenticated enrolled foreground printer",()=>{
  const input={now:10000,pendingUntil:16000,enrolled:true,visible:true};
  expect(checkoutWakeBurstDeadline(input)).toBe(15000);
  expect(checkoutWakeBurstDeadline({...input,now:15000})).toBe(16000);
  expect(checkoutWakeBurstDeadline({...input,now:16000})).toBe(0);
  expect(checkoutWakeBurstDeadline({...input,enrolled:false})).toBe(0);
  expect(checkoutWakeBurstDeadline({...input,visible:false})).toBe(0);
 });
 it("keeps single flight, durable ledger, fail closed and payment commit boundary",()=>{
  const agent=read("components/printing/windows-native-print-agent.tsx");
  expect(agent).toContain("if (stopped || inFlight) return;");
  expect(agent).toContain("markAttempted(job.id)");
  expect(agent.indexOf("markAttempted(job.id)")).toBeLessThan(agent.indexOf("await printWindowsReceiptHtml(job.html"));
  expect(agent).toContain("if (spoolAccepted) throw error;");
  expect(agent).toContain("checkoutWakePendingUntil = 0;\n        urgentWakePending = false;");
  expect(agent).toContain("nextMs = 15_000;");
  expect(agent).toContain("checkoutWakePendingUntil = Date.now() + 16_000;");
  const payment=read("app/api/pos/payments/route.ts");
  expect(payment).toContain("if (!duplicatePaymentReplay)");
  expect(payment.indexOf("if (!txResult.ok)")).toBeLessThan(payment.indexOf("const committedPrintTask"));
  const sales=read("components/pos/pos-sales-module.tsx");
  expect(sales).toContain("createPaymentNoticeQrLoader(loadPaymentNoticeQr)");
  expect(sales).toContain("await imageSourceToDataUri(qrSource)");
 });
});
