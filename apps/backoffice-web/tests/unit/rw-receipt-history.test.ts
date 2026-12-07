import {describe,it,expect} from "vitest";
import {verifyReceiptHistoryRow} from "@/lib/retail-wholesale/receipt-history";
import {warehouseDocumentHtml} from "@/lib/retail-wholesale/warehouse-document-print";
const id=(n:number)=>"00000000-0000-0000-0000-"+String(n).padStart(12,"0");
const scope={branchId:id(11),orderId:id(12),lineId:id(13),sku:"000123"};
const result={purchase_line_id:scope.lineId,received_quantity:5,receipt_cost_minor:125,remaining_quantity:3,gl_posted:false};
const event={request_id:id(14),purchase_line_id:scope.lineId,actor_id:id(15),quantity:2,cost_minor:125,response:result,created_at:"2026-12-06T03:00:00Z"};
const cmd={request_id:event.request_id,actor_id:event.actor_id,payload:{operation:"rw_live_goods_receipt",branch_id:scope.branchId,order_id:scope.orderId,purchase_line_id:scope.lineId,quantity:2,evidence_ref:"SUP-DELIVERY-001"},result};
describe("RW verified GRN documents",()=>{
 it("prints only a real receipt event for its exact command and scope",()=>{
  const row=verifyReceiptHistoryRow(scope,event,cmd);
  expect(row).toMatchObject({requestId:id(14),sku:"000123",quantity:2,costMinor:125,evidenceRef:"SUP-DELIVERY-001"});
  expect(verifyReceiptHistoryRow(scope,{...event,response:{gl_posted:false,remaining_quantity:3,receipt_cost_minor:125,received_quantity:5,purchase_line_id:scope.lineId}},cmd)).toEqual(row);
 });
 it("denies mismatched branch, order, line, actor, operation or request",()=>{
  for(const patch of [{branch_id:id(99)},{order_id:id(99)},{purchase_line_id:id(99)},{operation:"rw_live_branch_receive"}])expect(verifyReceiptHistoryRow(scope,event,{...cmd,payload:{...cmd.payload,...patch}})).toBeNull();
  expect(verifyReceiptHistoryRow(scope,event,{...cmd,actor_id:id(99)})).toBeNull();
  expect(verifyReceiptHistoryRow(scope,event,{...cmd,request_id:id(99)})).toBeNull();
  expect(verifyReceiptHistoryRow(scope,event,undefined)).toBeNull();
 });
 it("denies changed amounts, unsafe integers, missing evidence, or a different response",()=>{
  for(const patch of [{quantity:3},{cost_minor:126},{cost_minor:Number.MAX_SAFE_INTEGER+1},{response:{...result,remaining_quantity:999}},{created_at:"invalid"}])expect(verifyReceiptHistoryRow(scope,{...event,...patch},cmd)).toBeNull();
  expect(verifyReceiptHistoryRow(scope,event,{...cmd,payload:{...cmd.payload,evidence_ref:""}})).toBeNull();
  expect(verifyReceiptHistoryRow(scope,event,{...cmd,result:{...result,gl_posted:true}})).toBeNull();
 });
 it("escapes arbitrary text in warehouse A4 documents",()=>{
  const html=warehouseDocumentHtml({title:"<script>alert(1)</script>",identity:id(14),fields:[["supplier","<img src=x>"]],headers:["SKU"],rows:[["000123"]],note:"Reference copy",printLabel:"Print"});
  expect(html).toContain("size:A4 portrait");
  expect(html).toContain("&lt;script&gt;");
  expect(html).not.toContain("<script>");
  expect(html).not.toContain("<img");
 });
});
