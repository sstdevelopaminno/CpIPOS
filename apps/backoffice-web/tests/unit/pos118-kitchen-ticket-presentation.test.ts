import {describe, expect, it} from "vitest";
import {renderKitchenTicketHtml} from "../../src/lib/printing/kitchen-ticket-html-template";
const data = {storeName:"restaurant",branchName:"branch",zoneName:"kitchen",zoneCode:"002",queueNo:18,roundNo:1,orderNo:"ORDER-PRIVATE-123",orderType:"dine_in",tableLabel:"11",ticketId:"TICKET-PRIVATE-456",eventType:"new",createdAtIso:"2026-12-24T16:00:00Z",paperWidthMm:80 as const,items:[{name:"noodles",quantity:1}]};
describe("POS118 kitchen ticket presentation",()=>{
  it("preserves references on all ordinary documents",()=>{
    const html=renderKitchenTicketHtml(data);
    expect(html).toContain("ORDER-PRIVATE-123");
    expect(html).toContain("TICKET-PRIVATE-456");
  });
  it("hides only display references; retains table, queue, round, product",()=>{
    for (const paperWidthMm of [58,80] as const) {
      const html=renderKitchenTicketHtml({...data,paperWidthMm,hideTechnicalReferences:true});
      expect(html).not.toContain("ORDER-PRIVATE-123");
      expect(html).not.toContain("TICKET-PRIVATE-456");
      expect(html).toContain("<strong>18</strong>");
      expect(html).toContain("<strong>11</strong>");
      expect(html).toContain("noodles");
    }
  });
});
