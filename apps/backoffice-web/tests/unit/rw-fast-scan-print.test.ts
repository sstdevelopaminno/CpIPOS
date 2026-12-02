import {describe,it,expect} from "vitest";
import {readFileSync} from "node:fs";
import {rwCheckoutReady,RW_LATE_SUFFIX_MS,RW_MAX_WAITING_SCANS,RW_WINDOWS_SCAN_EVENT} from "../../src/lib/retail-wholesale/windows-scan-bridge";
const read=(path:string)=>readFileSync(new URL("../../src/"+path,import.meta.url),"utf8");
describe("RW rapid scan, checkout and Windows print",()=>{
 it("permits immediate checkout after explicit scan terminator, never while queued or failed",()=>{
  const state={busy:false,queued:0,pendingScan:false,lateSuffixUntil:0,now:100,failed:false};
  expect(rwCheckoutReady(state)).toBe(true);
  for(const patch of [{busy:true},{queued:1},{pendingScan:true},{failed:true},{lateSuffixUntil:101}])expect(rwCheckoutReady({...state,...patch})).toBe(false);
  expect(rwCheckoutReady({...state,lateSuffixUntil:100+RW_LATE_SUFFIX_MS,now:100+RW_LATE_SUFFIX_MS})).toBe(true);
  expect(RW_MAX_WAITING_SCANS).toBe(64);
 });
 it("uses one distinct RW event, with an actual committed React cart before ACK",()=>{
  expect(RW_WINDOWS_SCAN_EVENT).not.toBe("cpipos:general-sale-add-product");
  const scanner=read("components/pos/pos-general-sale-table-controller.tsx");
  const sale=read("components/pos/pos-sales-module.tsx");
  expect(scanner).toContain("rw ? RW_WINDOWS_SCAN_EVENT : GENERAL_SALE_ADD_PRODUCT_EVENT");
  expect(scanner).toContain("await addLookupProductToReactCart(product, quantity, true)");
  expect(scanner).toContain(".posui-cart-panel .posui-btn--checkout");
  expect(sale).toContain("cartRef.current = cart;");
  expect(sale).toContain("flushSync(() => { status=rwScanAddRef.current");
  expect(sale).toContain("window.addEventListener(RW_WINDOWS_SCAN_EVENT,receive)");
  expect(sale).toContain("cartQty + quantity > Number(stockUnits)");
 });
 it("keeps the new print fast path scoped to producer-authorized bound RW receipts and notices",()=>{
  const service=read("lib/printing/routed-print-service.ts");
  const route=read("app/api/pos/windows-print/agent/route.ts");
  const agent=read("components/printing/windows-native-print-agent.tsx");
  const local=read("lib/printing/windows-local-printer-test.ts");
  expect(service).toContain("rwSessionDeviceCode:args.session?.device_code??null");
  expect(service).toContain("rwThermal && rwSessionDeviceCode && args.runtimeDeviceCode===rwSessionDeviceCode");
  expect(service).toContain("windows_device_code===rwSessionDeviceCode");
  expect(service).toContain("rwNotice&&isBoundRwNoticeRoute(route)?{rw_windows_fast_document:true}");
  expect(route).toContain('metadata.rw_windows_fast_document===true');
  expect(route).toContain('metadata.request_source==="pos_payment" || metadata.request_source==="pos_payment_notice"');
  expect(route).toContain("health.data?.pos_session_id===session.id && supportsCoreWindowsWarmRenderer");
  expect(route).toContain("asRecord(assignedProfile.metadata).windows_html_fast_renderer===true");
  expect(agent).toContain('job.rw_fast_document===true && job.fast_html===true');
  expect(agent).toContain("markAttempted(job.id)");
  expect(agent).toContain("confirmWindowsSpoolAck(");
  expect(local).toContain("options.verifiedRwWarm === true || warmedRuntimeToken === runtime.bridge_token");
 });
});
