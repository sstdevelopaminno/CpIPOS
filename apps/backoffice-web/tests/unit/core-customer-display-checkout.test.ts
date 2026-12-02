import {describe,it,expect} from "vitest";
import {buildCoreDisplaySaleState} from "../../src/lib/customer-display-v2";
const A={product_id:"a",name:"Table A",quantity:1,price:50};
const B={product_id:"b",name:"Table B",quantity:2,price:100};
const bill={order_no:"B-02",items:[B,{...A,quantity:0}],total_amount:185,discount_amount:15};
const base={cart:[A],orderNo:"A-01",pricing:{subtotal_amount:50,discount_amount:0,total_amount:50},review:null,cash:null,transfer:null,receipt:null,receiptSaved:false,tableUnavailable:false,cashReceived:200,qrUrl:null,nowIso:"2026-12-02T10:00:00Z"};
describe("core second monitor selected checkout snapshot",()=>{
 it("all ordinary modes use actual cart and exact cashier pricing",()=>{
  expect(buildCoreDisplaySaleState(base)).toMatchObject({cart:[A],orderNo:"A-01",pricing:base.pricing,paymentState:null});
 });
 it("dine-in and buffet review uses selected committed bill, not the stale cart",()=>{
  expect(buildCoreDisplaySaleState({...base,review:bill})).toMatchObject({cart:[B],orderNo:"B-02",pricing:{subtotal_amount:200,discount_amount:15,total_amount:185}});
 });
 it("clears previous table when switching or browsing tables",()=>{
  expect(buildCoreDisplaySaleState({...base,tableUnavailable:true})).toMatchObject({cart:[],orderNo:null,pricing:{total_amount:0},paymentState:null});
 });
 it("shows cash received, correct table due and change",()=>{
  expect(buildCoreDisplaySaleState({...base,cash:bill}).paymentState).toMatchObject({phase:"cash",order_no:"B-02",total_amount:185,cash_received:200,change_amount:15});
 });
 it("shows actual QR or pending, without old cart or fabricated QR",()=>{
  expect(buildCoreDisplaySaleState({...base,transfer:bill,qrUrl:"/bank-qr.png"}).paymentState).toMatchObject({phase:"qr",order_no:"B-02",total_amount:185,payment_qr_url:"/bank-qr.png"});
  expect(buildCoreDisplaySaleState({...base,transfer:bill}).paymentState?.payment_qr_url).toBeNull();
 });
 it("does not report paid until committed; clears QR and preserves cash result",()=>{
  const receipt={...bill,payment_method:"cash" as const,cash_received:200,change_amount:15};
  expect(buildCoreDisplaySaleState({...base,receipt}).paymentState).toBeNull();
  expect(buildCoreDisplaySaleState({...base,receipt,receiptSaved:true}).paymentState).toMatchObject({phase:"paid",order_no:"B-02",total_amount:185,change_amount:15,payment_qr_url:null});
 });
 it("a new table cannot inherit another table's payment or QR",()=>{
  const previous=buildCoreDisplaySaleState({...base,transfer:bill,qrUrl:"/bank-qr.png"});
  expect(previous.paymentState?.order_no).toBe("B-02");
  expect(buildCoreDisplaySaleState(base)).toMatchObject({orderNo:"A-01",paymentState:null});
 });
});
