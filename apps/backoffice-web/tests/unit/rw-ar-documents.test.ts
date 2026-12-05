import {describe,it,expect} from "vitest";
import {parseRwArDocuments,parseRwArStatement,rwArDocumentHtml,rwArStatementHtml} from "../../src/lib/retail-wholesale/ar-documents";
const id="00000000-0000-0000-0000-000000000c22",member="00000000-0000-0000-0000-000000000c01";
const ci={kind:"CI",documentNo:"CI-202612-000001",eventId:id,date:"2026-12-05",amountMinor:100152,snapshot:{seller:{name:"<script>alert(1)</script>",branch:"Branch",address:"Test"},customerName:"Customer",fiscal:{grandTotalMinor:100152,netBeforeTaxMinor:93600,vatMinor:6552},salesOrderNo:"SO-202612-000001",dueOn:"2027-01-04",items:[]},journalLines:[{accountRole:"receivable",debitMinor:100152,creditMinor:0},{accountRole:"sales_revenue",debitMinor:0,creditMinor:93600},{accountRole:"output_vat",debitMinor:0,creditMinor:6552}]};
const rc={kind:"RC",documentNo:"RC-202612-000001",eventId:"payment",date:"2026-12-05",amountMinor:40000,snapshot:{seller:ci.snapshot.seller,customerName:"Customer",invoiceNo:ci.documentNo,method:"transfer",evidence:"Synthetic transfer",paidBeforeMinor:0,outstandingAfterMinor:60152},journalLines:[{accountRole:"bank",debitMinor:40000,creditMinor:0},{accountRole:"receivable",debitMinor:0,creditMinor:40000}]};
const payload={quotationId:id,checkoutEnabled:false,canonicalGlPosted:false,documents:[ci,rc],collection:[]};
describe("RW AR document and statement projection",()=>{
 it("validates balanced entries and renders escaped A4 invoice and receipt",()=>{
  const d=parseRwArDocuments(payload,id).documents;
  expect(rwArDocumentHtml(d[0])).toContain("1,001.52");
  expect(rwArDocumentHtml(d[0])).toContain("&lt;script&gt;");
  expect(rwArDocumentHtml(d[0])).not.toContain("<script>");
  expect(rwArDocumentHtml(d[1])).toContain("601.52");
  expect(rwArDocumentHtml(d[1])).toContain("size:A4");
  expect(()=>parseRwArDocuments({...payload,canonicalGlPosted:true},id)).toThrow();
  expect(()=>parseRwArDocuments({...payload,documents:[ci,{...rc,journalLines:[{accountRole:"bank",debitMinor:40000,creditMinor:0}]}]},id)).toThrow();
  expect(()=>parseRwArDocuments({...payload,documents:[ci,ci]},id)).toThrow();
 });
 it("validates statement totals and final running balance",()=>{
  const s={memberId:member,asOf:"2026-12-05",checkoutEnabled:false,totalInvoicedMinor:100152,totalPaidMinor:40000,outstandingMinor:60152,entryCount:2,entries:[{documentNo:ci.documentNo,date:ci.date,quotationId:id,kind:"CI",amountMinor:100152,balanceMinor:100152},{documentNo:rc.documentNo,date:rc.date,quotationId:id,kind:"RC",amountMinor:40000,balanceMinor:60152}]};
  expect(rwArStatementHtml(parseRwArStatement(s,member))).toContain("601.52");
  expect(()=>parseRwArStatement({...s,outstandingMinor:1},member)).toThrow();
  expect(()=>parseRwArStatement({...s,entries:[]},member)).toThrow();
 });
});
