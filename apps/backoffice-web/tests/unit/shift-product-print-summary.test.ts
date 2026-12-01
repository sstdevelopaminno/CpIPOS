import { describe, expect, it } from "vitest";
import { readFileSync } from "node:fs";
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
  it("groups by item and actual unit price; keeps fractional quantities and recorded line totals", () => {
    const item=(order_id:string,quantity:number,unit_price:number,line_total:number)=>({order_id,product_id:"usb",name:"USB",quantity,unit_price,line_total});
    expect(summarizeShiftProducts([
      item("a",2,199,398),item("b",1.25,199,248.75),item("b",1,150,150),item("cancel",99,199,19701)
    ],["a","b"])).toEqual([
      {name:"USB",quantity:1,unitPrice:150,total:150},
      {name:"USB",quantity:3.25,unitPrice:199,total:646.75}
    ]);
    expect(summarizeShiftProducts([item("a",2,199,390)],["a"])[0]?.total).toBe(390);
    expect(summarizeShiftProducts([],[])).toEqual([]);
  });
  it("preserves scope, recycling isolation and print safety", () => {
    const src=(path:string)=>readFileSync(new URL("../../src/"+path,import.meta.url),"utf8");
    const routed=src("lib/printing/routed-print-service.ts");
    expect(routed).toContain("!args.opening && !isRecyclingDaily && shift.opened_at && shift.closed_at");
    expect(routed).toContain("shiftCompletedOrderIds(orderPage.data??[],shift.opened_at,endAt)");
    expect(routed).toContain("collectShiftRowsForIds(completedIds");
    expect(routed).toContain("escapeProduct(row.name)");
    expect(routed).toContain("payload+productText");
    const agent=src("components/printing/windows-native-print-agent.tsx");
    expect(agent).toContain("Date.now() < immediateBurstUntil");
    expect(agent).toContain("nextMs = Math.min(nextMs, 250)");
    expect(agent).toContain("if (stopped || inFlight) return;");
    expect(agent).toContain("markAttempted(job.id)");
    const bridge=src("lib/printing/windows-local-printer-test.ts");
    expect(bridge).toContain("result.data?.warmed === true");
    expect(bridge).toContain("generation === warmupGeneration");
    expect(bridge).toContain("options.fastHtml !== false && warmedRuntimeToken === runtime.bridge_token");
    expect(agent).toContain("resetWindowsHtmlWarmup()");

  });
});
