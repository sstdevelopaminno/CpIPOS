import {describe,it,expect} from "vitest";
import {quoteRwFiscal} from "../../src/lib/retail-wholesale/fiscal-quote";
import {reconcileRwReceipt,renderRwCommittedReceipt,rwReceiptPrintKey,type RwReceiptSnapshot} from "../../src/lib/printing/rw-committed-receipt";
const scope={tenantId:"tenant-A",branchId:"branch-A"};
function snapshot():RwReceiptSnapshot{
 const fiscal=quoteRwFiscal({lines:[{id:"A",grossMinor:3000}],billDiscount:{kind:"percent",bps:1000},vat:{mode:"inclusive",rateBps:700}});
 return {...scope,orderId:"order-A",orderNo:"RW-001",status:"completed",paidAtIso:"2026-12-03T07:00:00Z",priceMode:"retail",storeName:"<script>shop</script>",branchName:"สาขา 1",sellerName:"Seller",items:[{id:"A",name:"สินค้า <b>A</b>",sku:"A1",unit:"carton",quantity:1,piecesPerUnit:6,baseQuantity:6,unitMinor:500}],fiscal,paidMinor:2700,
 tender:{cashReceivedMinor:2000,changeMinor:300,lines:[{method:"cash",amountMinor:1700},{method:"bank_transfer",amountMinor:1000,referenceNo:"verified-fixture-1"}]}};
}
describe("RW committed receipt candidate",()=>{
 it("reconciles VAT inclusive, carton, split and change without double charging",()=>{
  const q=reconcileRwReceipt(snapshot(),scope);
  expect(q).toMatchObject({cash:1700,transfer:1000,received:2000,change:300,vatLabel:"VAT 7% (รวมในราคา)"});
  expect(q.items[0]).toMatchObject({baseQuantity:6,grossMinor:3000,netMinor:2523,vatMinor:177,dueMinor:2700});
 });
 it.each([58,80,"A5","A4"] as const)("renders %s from the same snapshot with escaped labels and explicit test notice",paper=>{
  const s=snapshot(),before=JSON.stringify(s);
  const html=renderRwCommittedReceipt(s,scope,{paper});
  expect(html).toMatch(paper===58||paper===80?new RegExp(`size:\\s*${paper}mm`):new RegExp(`size:\\s*${paper} portrait`));
  for(const value of ["RW-001","1 ลัง","30.00","25.23","1.77","27.00","17.00","10.00","20.00","3.00","ไม่ใช่ใบกำกับภาษี","&lt;script&gt;shop&lt;/script&gt;"])expect(html).toContain(value);
  expect(html).not.toContain("<script>shop</script>");
  expect(JSON.stringify(s)).toBe(before);
 });
 it("rejects unauthorized scope and unsettled or inconsistent snapshots",()=>{
  expect(()=>reconcileRwReceipt(snapshot(),{...scope,branchId:"other"})).toThrow();
  const s=snapshot();s.status="queued" as RwReceiptSnapshot["status"];expect(()=>reconcileRwReceipt(s,scope)).toThrow();
  const p=snapshot();p.paidMinor--;expect(()=>reconcileRwReceipt(p,scope)).toThrow();
  const t=snapshot();t.tender.changeMinor++;expect(()=>reconcileRwReceipt(t,scope)).toThrow();
  const f=snapshot();f.fiscal.vatMinor++;expect(()=>reconcileRwReceipt(f,scope)).toThrow();
  const u=snapshot();u.items[0].baseQuantity=5;expect(()=>reconcileRwReceipt(u,scope)).toThrow();
  const e=snapshot();delete e.tender.lines[1].referenceNo;expect(()=>reconcileRwReceipt(e,scope)).toThrow();
 });
 it("uses stable original and distinct explicit reprint keys without changing the receipt number",()=>{
  const k=rwReceiptPrintKey(scope,"order-A","printer-A");
  expect(rwReceiptPrintKey(scope,"order-A","printer-A")).toBe(k);
  expect(rwReceiptPrintKey(scope,"order-A","printer-A","copy-1")).not.toBe(k);
  expect(rwReceiptPrintKey(scope,"order-A","printer-B")).not.toBe(k);
  expect(renderRwCommittedReceipt(snapshot(),scope,{paper:80,reprint:true})).toContain("REPRINT");
 });
});
