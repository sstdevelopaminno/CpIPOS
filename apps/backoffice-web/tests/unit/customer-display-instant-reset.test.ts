import {describe,it,expect} from "vitest";
import {readFileSync} from "node:fs";
import {resolve} from "node:path";
import {CUSTOMER_DISPLAY_V2_PAID_VISIBLE_MS,expireCustomerDisplayPaidState,resolveCustomerDisplayV2Phase,type CustomerDisplayV2Payload} from "../../src/lib/customer-display-v2";
const now=1_800_000_000_000;
const paid:CustomerDisplayV2Payload={version:2,phase:"paid",store_name:"Store A",store_logo_url:"https://example.com/logo.png",branch_name:"Branch",device_id:"dev",device_code:"POS-01",device_name:"POS",order_no:"B1",items:[{product_id:"1",name:"Item",quantity:1,price:100}],subtotal_amount:100,discount_amount:0,total_amount:100,cash_received:100,change_amount:0,payment_method:"cash",payment_qr_url:"https://example.com/stale.png",media_urls:[],updated_at:new Date(now).toISOString(),last_activity_at:new Date(now).toISOString()};
const read=(p:string)=>readFileSync(resolve(process.cwd(),p),"utf8");
describe("instant bill reset",()=>{
 it("expires confirmed paid state after 500ms without losing store branding or retaining bill data",()=>{
  expect(CUSTOMER_DISPLAY_V2_PAID_VISIBLE_MS).toBe(500);
  expect(expireCustomerDisplayPaidState(paid,now+499)).toBe(paid);
  const idle=expireCustomerDisplayPaidState(paid,now+500);
  expect(idle).toMatchObject({phase:"idle",store_name:"Store A",store_logo_url:paid.store_logo_url,order_no:null,items:[],total_amount:0,payment_qr_url:null,payment_method:null,cash_received:null,change_amount:null});
  expect(expireCustomerDisplayPaidState(idle,now+900)).toBe(idle);
  expect(expireCustomerDisplayPaidState({...paid,phase:"qr"},now+900).phase).toBe("qr");
 });
 it("returns to idle for cleared bill or cart for a new bill without old payment state",()=>{
  expect(resolveCustomerDisplayV2Phase({nowMs:now,lastActivityAtMs:now,itemCount:0,paymentState:null})).toBe("idle");
  expect(resolveCustomerDisplayV2Phase({nowMs:now,lastActivityAtMs:now,itemCount:1,paymentState:null})).toBe("cart");
 });
 it("uses committed receipt confirmation rather than optimistic receipt dialog and clears on close",()=>{
  const observer=read("src/components/pos/pos-customer-display-v2-payment-observer.tsx");
  const modals=read("src/components/pos/pos-payment-modals.tsx");
  const publisher=read("src/components/pos/pos-customer-display-v2-publisher.tsx");
  const sales=read("src/components/pos/pos-sales-module.tsx");
  expect(modals).toContain('data-cdv2-receipt-saved={receiptSaved ? "1" : "0"}');
  expect(observer).toContain('receipt.dataset.cdv2ReceiptSaved === "1"');
  expect(observer).toContain("receiptId === lastConfirmedReceipt");
  expect(observer).not.toContain("CUSTOMER_DISPLAY_V2_PAID_VISIBLE_MS");
  expect(sales).toContain("new CustomEvent(CUSTOMER_DISPLAY_V2_SALE_STATE_EVENT");
  expect(publisher).toContain("latestSale?.cart");
  expect(publisher).toContain("!detail.paymentOpen");
  expect(publisher).toContain("pendingRef.current = null;\n      if (publishedSignatureRef.current === signature) return;");
  expect(publisher).toContain('payment_qr_url: phase === "qr"');
 });
});
