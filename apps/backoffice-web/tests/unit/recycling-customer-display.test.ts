import {describe,it,expect} from "vitest";
import {buildRecyclingDisplay,type RecyclingDisplayInput} from "../../src/lib/recycling-customer-display";
import {isCustomerDisplayPayloadFresh,CUSTOMER_DISPLAY_V2_PAID_VISIBLE_MS} from "../../src/lib/customer-display-v2";
const now=1_800_000_000_000;
const input:RecyclingDisplayInput={storeName:"Synthetic",branchName:"Main",deviceCode:"POS-01",direction:"buy",ready:true,subtotalMinor:1234,vatMinor:0,lines:[{product_id:"A",name:"Sample",quantity:0.125,quantity_label:"125 กรัม",price:98.72,price_unit_label:"กก.",line_total:12.34}]};
describe("CUSTOM Recycling customer display",()=>{
 it("shows exact line satang and weight label rather than recalculating from rounded quantity",()=>{
  const p=buildRecyclingDisplay(input,now);expect(p.phase).toBe("cart");expect(p.transaction_kind).toBe("recycling_buy");expect(p.items[0].line_total).toBe(12.34);expect(p.items[0].quantity_label).toBe("125 กรัม");expect(p.total_amount).toBe(12.34);expect(p.cash_received).toBeNull();
 });
 it("shows sell VAT only when verified; never presents a pending quote as final",()=>{
  const sale={...input,direction:"sell" as const,vatMinor:86};
  expect(buildRecyclingDisplay(sale,now).total_amount).toBe(13.20);
  expect(buildRecyclingDisplay(sale,now).tax_amount).toBe(.86);
  expect(buildRecyclingDisplay({...sale,ready:false},now).phase).toBe("idle");
 });
 it("shows only confirmed receipt amount, never invents cash change, expires after the short paid confirmation",()=>{
  const committed={...input,lines:[],confirmed:{direction:"buy" as const,receiptNo:"SYN-1",totalMinor:1235,confirmedAt:now}};
  const p=buildRecyclingDisplay(committed,now);expect(p.phase).toBe("paid");expect(p.total_amount).toBe(12.35);expect(p.order_no).toBe("SYN-1");expect(p.change_amount).toBeNull();
  expect(buildRecyclingDisplay(committed,now+CUSTOMER_DISPLAY_V2_PAID_VISIBLE_MS).phase).toBe("idle");
 });
 it("expires stale customer state even when the transport fails",()=>{
  const p=buildRecyclingDisplay(input,now);expect(isCustomerDisplayPayloadFresh(p,now+19000)).toBe(true);expect(isCustomerDisplayPayloadFresh(p,now+21000)).toBe(false);
  expect(isCustomerDisplayPayloadFresh({...p,updated_at:"invalid"},now)).toBe(false);
 });
});
