import { describe, expect, it } from "vitest";
import { readFileSync } from "node:fs";
import { isSuphalakCounterScope } from "@/lib/retail-wholesale/suphalak-counter-scope";
import { shiftCompletedOrderIds, summarizeShiftProducts, type ShiftSalesOrder } from "@/lib/pos-shift-sales-summary";

describe("shift close product report", () => {
  const order=(id:string,status:string,created_at:string):ShiftSalesOrder=>({id,status,created_at,total_amount:100,grand_total:100});
  const start="2026-12-01T01:00:00Z", end=new Date("2026-12-01T09:00:00Z");
  it("uses only completed orders inside the reconciled shift window", () => {
    expect(shiftCompletedOrderIds([
      order("paid","completed","2026-12-01T02:00:00Z"),
      order("cancelled","cancelled","2026-12-01T02:00:00Z"),
      order("open","open","2026-12-01T03:00:00Z"),
      order("late","completed","2026-12-01T09:00:01Z"),
      order("early","completed","2026-12-01T00:59:59Z")
    ],start,end)).toEqual(["paid"]);
  });
  it("uses catalog labels when sale snapshots are absent, combines price points and never prints IDs", () => {
    const id="c8db5532-1ca9-4e20-a62c-85074f25e5469";
    const item=(order_id:string,quantity:number,unit_price:number,line_total:number,name:string|null=null)=>({order_id,product_id:id,name,quantity,unit_price,line_total});
    const catalog=[{id,name:"สายชาร์จ USB",sku:"03394128480304"}];
    expect(summarizeShiftProducts([
      item("a",2,199,398),item("b",1.25,199,248.75,id),item("b",1,150,150),item("cancel",99,199,19701)
    ],["a","b"],catalog)).toEqual([
      {name:"สายชาร์จ USB",sku:"03394128480304",quantity:4.25,total:796.75}
    ]);
    expect(summarizeShiftProducts([item("a",2,199,390)],["a"],catalog)[0]?.total).toBe(390);
    expect(summarizeShiftProducts([item("a",1,199,199,id)],["a"])).toEqual([{name:"",sku:"",quantity:1,total:199}]);
    expect(summarizeShiftProducts([item("a",1,199,199,"USB snapshot")],["a"],catalog)[0]?.name).toBe("USB snapshot");
    expect(summarizeShiftProducts([],[])).toEqual([]);
  });
  it("suppresses only the authorized Suphalak 001 sold-product appendix, not totals or other branches", () => {
    const tenant = "5abc8248-7218-43fa-8e93-a3c64b74b81e";
    const branch = "deb0edfd-28eb-4e4f-ac2b-b31521818f71";
    expect(isSuphalakCounterScope(tenant, branch)).toBe(true);
    expect(isSuphalakCounterScope(tenant, "other-branch")).toBe(false);
    expect(isSuphalakCounterScope("other-tenant", branch)).toBe(false);
    expect(isSuphalakCounterScope(tenant, null)).toBe(false);
    const routed=readFileSync(new URL("../../src/lib/printing/routed-print-service.ts", import.meta.url), "utf8");
    expect(routed).toContain("!isSuphalakCounterScope(args.auth.tenantId, args.auth.branchId)");
    const gate = routed.indexOf("!isSuphalakCounterScope(args.auth.tenantId, args.auth.branchId)");
    expect(gate).toBeGreaterThan(routed.indexOf("const salesTotal = completed.reduce"));
    expect(gate).toBeLessThan(routed.indexOf("const lines = await collectShiftRowsForIds(completedIds", gate));
    expect(routed).toContain("let productRows: ReturnType<typeof summarizeShiftProducts> | null = null");
    expect(routed).toContain("const productText = productRows ?");
    expect(routed).toContain("const productHtml = productRows ?");
    expect(routed).toContain("orderCount: rwSummary?.order_count??completed.length");
    expect(routed).toContain("salesTotal:rwSummary?.sales_total??salesTotal");
    expect(routed).toContain("cashTotal:rwSummary?.cash_total,transferTotal:rwSummary?.transfer_total");
  });
  it("preserves scope, recycling isolation and print safety", () => {
    const src=(path:string)=>readFileSync(new URL("../../src/"+path,import.meta.url),"utf8");
    const routed=src("lib/printing/routed-print-service.ts");
    expect(routed).toContain("!args.opening && !isRecyclingDaily && shift.opened_at && shift.closed_at");
    expect(routed).toContain("shiftCompletedOrderIds(orderPage.data??[],shift.opened_at,endAt)");
    expect(routed).toContain("collectShiftRowsForIds(completedIds");
    expect(routed).toContain("escapeProduct(row.name)");
    expect(routed).toContain('select("id,name,sku").eq("tenant_id",args.auth.tenantId!)');
    expect(routed).toContain("summarizeShiftProducts(soldLines,completedIds,catalog.data??[])");
    expect(routed).toContain('escapeProduct(row.sku||"—")');
    expect(routed).not.toContain("row.unitPrice");
    expect(routed).toContain("payload+productText");
    const agent=src("components/printing/windows-native-print-agent.tsx");
    expect(agent).toContain("Date.now() < immediateBurstUntil");
    expect(agent).toContain("nextMs = Math.min(nextMs, 250)");
    expect(agent).toContain("if (stopped || inFlight) return;");
    expect(agent).toContain("markAttempted(job.id)");
    const bridge=src("lib/printing/windows-local-printer-test.ts");
    expect(bridge).toContain("result.data?.warmed === true");
    expect(bridge).toContain("generation === warmupGeneration");
    expect(bridge).toContain("options.fastHtml !== false && (options.verifiedCoreWarm === true || options.verifiedRwWarm === true || warmedRuntimeToken === runtime.bridge_token)");
    expect(agent).toContain("verifiedCoreWarm: authenticatedCoreWarmRenderer && job.fast_html === true");
    expect(agent).toContain("response.core_warm_renderer === true && response.prewarm_fast_html === true");
    expect(agent).toContain("resetWindowsHtmlWarmup()");

  });
  it("auto prints only newly committed eligible main/RW shifts or exact Hua open/replacement close pilot, preserves specialist isolation",()=>{
    const src=(path:string)=>readFileSync(new URL("../../src/"+path,import.meta.url),"utf8");
    const open=src("app/api/pos/shifts/open/route.ts"),close=src("app/api/pos/shifts/close/route.ts");
    const routed=src("lib/printing/routed-print-service.ts");
    expect(open).toContain("!recyclingRequested && !opticalShift.enabled");
    expect(close).toContain("!recyclingShiftMode && !opticalPolicy.enabled");
    expect(routed).toContain('packageCode!=="custom"');
    expect(routed).toContain('huaOpenPilot=packageCode==="custom" && args.kind==="open"');
    expect(routed).toContain("isHuaPos118ShiftOpenScope(args.auth,args.session,args.runtimeDeviceCode)");
    expect(routed).toContain("routes = routes.filter(route => isHuaPos118ShiftOpenRoute(route, allowReplacement))");
    expect(routed).toContain("const allowReplacement = isHuaPos118ShiftReplacementScope(args.auth, args.session, args.runtimeDeviceCode)");
    expect(routed).toContain('huaClosePilot=packageCode==="custom" && args.kind==="close"');
    expect(routed).toContain("routes = routes.filter(isHuaPos118ShiftReplacementRoute)");
    expect(routed).toContain('args.idempotencyKey !== `shift-report:${args.shiftId}:auto-first-close-v1`');
    expect(routed).toContain("if (routes.length !== 1) return [];");
    expect(routed).toContain("active.length===1");
    expect(routed).toContain("if(!rwEnabled&&!mainAuto&&!huaOpenPilot&&!huaClosePilot)return");
    expect(routed).toContain("auto-first-${args.kind}-v1");
    expect(open.indexOf("await bindSessionToShift(createdShift.id)")).toBeLessThan(open.indexOf("await queueRwShiftTransition("));
    expect(close.indexOf("if (closeTotalsUpdate.error)")).toBeLessThan(close.indexOf("await queueRwShiftTransition("));
    expect(close).toContain("completedOrderIds:shiftCompletedOrderIds(orders,shift.opened_at,shiftSummaryEndAt)");
    expect(routed).toContain("completedOrderIds ? Promise.resolve({data:[],error:null})");
    expect(routed).toContain("completedOrderIds ?? shiftCompletedOrderIds");
    expect(routed).toContain("quantityText(row.quantity)");
    expect(routed).toContain("quantityText(totalQuantity)");
    expect(routed).toContain("break-inside:avoid");
    expect(routed).toContain("escapeProduct(skuLabel)");
    for(const path of ["components/pos/pos-shift-history-module.tsx","components/pos/pos-shift-cycle-guard-core.tsx"]){
      expect(src(path)).toContain('new Event("cpi-windows-fast-print-prime")');
      expect(src(path)).toContain('new Event("cpi-windows-print-agent-wake")');
    }
  });

});
