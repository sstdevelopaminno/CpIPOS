import { describe, expect, it } from "vitest";
import { readFileSync } from "node:fs";
import { renderReceiptHtml } from "@/lib/printing/receipt-html-template";
import { renderPaymentNoticeHtml } from "@/lib/printing/payment-notice-html-template";
import { renderKitchenTicketHtml } from "@/lib/printing/kitchen-ticket-html-template";
import { renderRwShiftSlip } from "@/lib/printing/rw-thermal-layout";
import { renderRecyclingDailyShiftCloseHtml, recyclingDailyShiftCloseText } from "@/lib/printing/recycling-daily-shift-close-slip";

const data={storeName:"Test Store",branchName:"Test Branch",sellerName:"Cashier",orderNo:"T-1",items:[{name:"Widget",quantity:2,unitPrice:50,lineTotal:100}],discountAmount:0,totalAmount:100};
const when="2026-12-01T10:00:00Z";
describe("printing follows the requesting user's language across shared templates",()=>{
  it.each([
    ["th","ยอดสุทธิ","ยอดที่ต้องชำระ","ใบสั่งอาหารเข้าครัว","ใบปิดกะ","สรุปปิดกะ"],
    ["en","Net total","Amount due","Kitchen order","Shift closing slip","Shift closing summary"],
    ["lo","ຍອດສຸດທິ","ຍອດທີ່ຕ້ອງຊຳລະ","ໃບສັ່ງອາຫານ","ໃບປິດກະ","ສະຫຼຸບປິດກະ"]
  ] as const)("renders %s labels on each document with original product data", (languageCode,sale,notice,kitchen,shift,recycling)=>{
    const html=renderReceiptHtml({...data,paperWidthMm:80,paidAtIso:when,paymentMethod:"cash",languageCode});
    expect(html).toContain('lang="'+languageCode+'"'); expect(html).toContain(sale);expect(html).toContain("Widget");expect(html).toContain("100.00");
    const n=renderPaymentNoticeHtml({...data,paperWidthMm:80,createdAtIso:when,languageCode});
    expect(n).toContain('lang="'+languageCode+'"');expect(n).toContain(notice);expect(n).toContain("100.00");
    const k=renderKitchenTicketHtml({storeName:data.storeName,branchName:data.branchName,zoneName:"Kitchen",zoneCode:"K",queueNo:1,roundNo:1,orderNo:"T-1",orderType:"dine_in",ticketId:"K-1",eventType:"new",createdAtIso:when,paperWidthMm:80,items:[{name:"Widget",quantity:2}],languageCode});
    expect(k).toContain(kitchen);expect(k).toContain('lang="'+languageCode+'"');expect(k).toContain("Widget");
    const slip=renderRwShiftSlip({paper:80,kind:"close",branchName:data.branchName,shiftId:"synthetic",openedAt:when,closedAt:when,openingCash:100,expectedCash:200,actualCash:200,orderCount:1,salesTotal:100,cashCounted:true,languageCode});
    expect(slip).toContain(shift);expect(slip).toContain('lang="'+languageCode+'"');expect(slip).toContain("100.00");
    const r={id:"synthetic",branchName:"Test Branch",openedAt:when,closedAt:when,openingCash:100,expectedCash:200,actualCash:200,metadata:{recycling_sell_count:1,recycling_cash_in_minor:10000},languageCode};
    expect(renderRecyclingDailyShiftCloseHtml(r,80)).toContain(recycling);
    expect(recyclingDailyShiftCloseText(r)).toContain("100.00");
  });
  it("takes language before deferred print dispatch and drains next job only after confirmed ack",()=>{
    const src=(path:string)=>readFileSync(new URL("../../src/"+path,import.meta.url),"utf8");
    const payments=src("app/api/pos/payments/route.ts");
    expect(payments.indexOf("const receiptLanguage = await getCurrentLanguage()")).toBeLessThan(payments.indexOf("after(async () =>"));
    expect(payments).toContain("languageCode: receiptLanguage");
    const routed=src("lib/printing/routed-print-service.ts");
    expect(routed).toContain("args.languageCode ?? getCurrentLanguage()");
    expect(routed).toContain("const [routes, currencyCode, receiptLanguage");
    const agent=src("components/printing/windows-native-print-agent.tsx");
    expect(agent.indexOf('if (acknowledgement.status !== "printed")')).toBeLessThan(agent.indexOf("nextMs = 0;"));
    expect(agent).toContain("if (stopped || inFlight) return;");
    expect(agent).toContain("if (spoolAccepted) throw error;");
  });
});
