import {describe,it,expect} from "vitest";
import {rwPurchaseDocumentHtml} from "../../src/lib/retail-wholesale/purchase-document-print";
import {parseLivePurchasingCommand} from "../../src/lib/retail-wholesale/live-purchasing-command";
const id="00000000-0000-0000-0000-000000000502";
describe("RW procurement document and live fence",()=>{
 it("prints only reconciled A4 lines with escaped supplier fields",()=>{
  const d={kind:"PO" as const,number:"PO-1",supplier:"<script>alert(1)</script>",warehouse:"Test",status:"approved",termsDays:30,netMinor:100000,lines:[{sku:"00001",quantity:10,unit_net_minor:10000}]};
  const html=rwPurchaseDocumentHtml(d);expect(html).toContain("size:A4");expect(html).toContain("1,000.00");expect(html).toContain("00001");expect(html).toContain("&lt;script&gt;");expect(html).not.toContain("<script>");
  expect(()=>rwPurchaseDocumentHtml({...d,netMinor:1})).toThrow();
  expect(()=>rwPurchaseDocumentHtml({...d,lines:[{...d.lines[0],quantity:1.5}]})).toThrow();
 });
 it("rejects candidate-only commands at the live parser boundary",()=>{
  for(const v of [{action:"save_supplier_terms",supplierId:id,revision:0,termDays:30},{action:"create_requisition",requestId:id,supplierId:id,warehouseId:id,termsRevision:1,reason:"Synthetic restock",lines:[{sku:"X",quantity:1,unit_net_minor:100}]},{action:"approve_requisition",requisitionId:id},{action:"convert_requisition",requestId:id,requisitionId:id,orderNo:"PO-1"}])expect(()=>parseLivePurchasingCommand(v)).toThrow();
  expect(parseLivePurchasingCommand({action:"approve_order",orderId:id})).toEqual({action:"approve_order",orderId:id});
 });
});
