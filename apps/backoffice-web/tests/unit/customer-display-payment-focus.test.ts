import {createElement} from "react";
import {renderToStaticMarkup} from "react-dom/server";
import {describe,it,expect} from "vitest";
import {PosCustomerDisplayV2Screen,type CustomerDisplayV2ScreenState} from "../../src/components/pos/pos-customer-display-v2-screen";
const base:CustomerDisplayV2ScreenState={phase:"cart",store_name:"Demo store",store_logo_url:"/mock-logo.png",items:[{product_id:"x",name:"Unique product",quantity:2,price:75}],total_amount:150,payment_method:null};
const render=(overrides:Partial<CustomerDisplayV2ScreenState>={},demo=false)=>renderToStaticMarkup(createElement(PosCustomerDisplayV2Screen,{lang:"th",state:{...base,...overrides},demo}));
describe("Customer Display V2 payment focus",()=>{
 it("renders the logo only in the empty idle state",()=>{
  const idle=render({phase:"idle",items:[],total_amount:0});
  expect(idle).toContain('src="/mock-logo.png"');
  expect(idle).not.toContain('data-testid="cdv2-items"');
  expect(idle).not.toContain('data-testid="cdv2-fixed-total"');
  const cart=render();
  expect(cart).toContain("Unique product");expect(cart).not.toContain('src="/mock-logo.png"');
  expect(cart).toContain('data-testid="cdv2-fixed-total"');
  expect(cart).toContain("position:sticky;bottom:0");
  expect(cart).toContain("overflow-y:auto");
 });
 it("renders only actual bank transfer QR and the bottom total, never item rows or branding",()=>{
  const qr=render({phase:"qr",payment_method:"bank_transfer",payment_qr_url:"/mock-qr.png"});
  expect(qr).toContain('data-testid="cdv2-transfer-focus"');
  expect(qr).toContain('src="/mock-qr.png"');
  expect(qr).not.toContain("Unique product");expect(qr).not.toContain('src="/mock-logo.png"');
  expect(qr).toContain('data-testid="cdv2-fixed-total"');
  expect(qr).not.toContain('data-testid="cdv2-items"');
 });
 it("does not fabricate a QR when the cashier has not supplied one and keeps mock preview nonpayable",()=>{
  const pending=render({phase:"qr",payment_method:"bank_transfer",payment_qr_url:null});
  expect(pending).toContain("กำลังรอ QR จากหน้าขาย");
  expect(pending).not.toContain('class="cdv2-qr-img"');
  expect(pending).not.toContain("Unique product");
  expect(render({phase:"qr",payment_method:"bank_transfer"},true)).toContain("ไม่สามารถชำระเงินจริง");
 });
 it("never renders QR in cash, cart, malformed qr or paid state",()=>{
  for(const state of [{phase:"cash",payment_method:"cash"},{phase:"cart",payment_method:"bank_transfer"},{phase:"qr",payment_method:"cash"},{phase:"paid",payment_method:"bank_transfer"}] as const){
   const html=render({...state,payment_qr_url:"/stale-qr.png"});
   expect(html).not.toContain('src="/stale-qr.png"');
   expect(html).not.toContain('data-testid="cdv2-transfer-focus"');
   expect(html).not.toContain('src="/mock-logo.png"');
   expect(html).toContain('data-testid="cdv2-fixed-total"');
  }
 });
 it("keeps paid confirmation without list, QR or cash-only rows for transfers",()=>{
  const paid=render({phase:"paid",payment_method:"bank_transfer",payment_qr_url:"/old.png"});
  expect(paid).toContain('data-testid="cdv2-paid-focus"');
  expect(paid).not.toContain('data-testid="cdv2-items"');
  expect(paid).not.toContain('class="cdv2-summary-line cdv2-cash-detail"');
  expect(paid).toContain("ชำระเงินสำเร็จ");
 });
 it("preserves exact Recycling line amount, unit and direction",()=>{
  const html=render({transaction_kind:"recycling_buy",items:[{product_id:"r",name:"Recycling",quantity:.125,price:98.72,line_total:12.34,quantity_label:"125 กรัม"}],total_amount:12.34});
  expect(html).toContain("125 กรัม");expect(html).toContain("12.34");expect(html).toContain("ยอดเงินที่ร้านจ่าย");expect(html).not.toContain('src="/mock-logo.png"');
 });
});
