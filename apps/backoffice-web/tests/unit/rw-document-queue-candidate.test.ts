import {describe,it,expect} from "vitest";
import {quoteRwFiscal} from "../../src/lib/retail-wholesale/fiscal-quote";
import {planRwReceiptQueue,assessRwPrintReplay} from "../../src/lib/printing/rw-document-queue-candidate";
import type {RwReceiptSnapshot} from "../../src/lib/printing/rw-committed-receipt";
const scope={tenantId:"t",branchId:"b"};
const receipt:RwReceiptSnapshot={...scope,orderId:"o",orderNo:"RW-1",status:"completed",paidAtIso:"2026-12-03T01:00:00Z",priceMode:"retail",storeName:"Store",branchName:"Branch",sellerName:"Seller",items:[{id:"a",name:"Carton",unit:"carton",quantity:1,piecesPerUnit:6,baseQuantity:6,unitMinor:500}],fiscal:quoteRwFiscal({lines:[{id:"a",grossMinor:3000}],billDiscount:{kind:"percent",bps:1000},vat:{mode:"inclusive",rateBps:700}}),paidMinor:2700,tender:{cashReceivedMinor:3000,changeMinor:300,lines:[{method:"cash",amountMinor:2700}]}};
const routes=[{...scope,id:"route-1",printerId:"printer-1",paper:58 as const,copies:2,enabled:true},{...scope,id:"route-2",printerId:"printer-2",paper:80 as const,copies:1,enabled:true}];
describe("RW print queue contract candidate",()=>{
 it("maps original receipt to stable scoped queue keys per route and copy",()=>{
  const jobs=planRwReceiptQueue(receipt,scope,routes);
  expect(jobs).toHaveLength(3);expect(new Set(jobs.map(j=>j.idempotencyKey)).size).toBe(3);
  expect(planRwReceiptQueue(receipt,scope,routes)).toEqual(jobs);
  expect(jobs[0].payloadJson).toMatchObject({vat_minor:177,total_minor:2700});
  expect(jobs[0].payloadText).toContain("TOTAL 27.00");
 });
 it("consumes the foundation SQL regression vector without repricing or recomputing VAT",()=>{
  // Mirrored SQL projection, not a database/HTTP integration test.
  const committed:RwReceiptSnapshot={...receipt,priceMode:"wholesale",items:[{id:"a",name:"Fixture carton",unit:"carton",quantity:1,piecesPerUnit:6,baseQuantity:6,unitMinor:400}],
   fiscal:{vat:{mode:"inclusive",rateBps:700},subtotalMinor:2400,lineDiscountMinor:0,billDiscountMinor:240,discountMinor:240,discountedMinor:2160,taxableBaseMinor:2019,netBeforeTaxMinor:2019,vatMinor:141,grandTotalMinor:2160,lines:[{id:"a",grossMinor:2400,lineDiscountMinor:0,billDiscountMinor:240,netBeforeTaxMinor:2019,vatMinor:141,grandTotalMinor:2160}]},
   paidMinor:2160,tender:{cashReceivedMinor:2000,changeMinor:840,lines:[{method:"bank_transfer",amountMinor:1000,referenceNo:"fixture-provider-reference"},{method:"cash",amountMinor:1160}]}};
  const before=JSON.stringify(committed),jobs=planRwReceiptQueue(committed,scope,routes);
  for(const job of jobs){
   expect(job.payloadJson).toMatchObject({subtotal_minor:2400,discount_minor:240,vat_minor:141,total_minor:2160});
   for(const text of ["TOTAL 21.60","Cash 11.60","Transfer 10.00","Received 20.00","Change 8.40"])expect(job.payloadText).toContain(text);
   expect(job.metadata.synthetic).toBe(true);
   expect(job.metadata.payload_html).toContain("21.60");
  }
  expect(JSON.stringify(committed)).toBe(before);
  expect(()=>planRwReceiptQueue({...committed,paidMinor:2161},scope,routes)).toThrow();
 });
 it("explicit copy retains original order and uses separate repeatable keys",()=>{
  const jobs=planRwReceiptQueue(receipt,scope,routes,"copy-1");
  expect(jobs[0].orderId).toBe(receipt.orderId);
  expect(jobs[0].idempotencyKey).not.toBe(planRwReceiptQueue(receipt,scope,routes)[0].idempotencyKey);
  expect(jobs).toEqual(planRwReceiptQueue(receipt,scope,routes,"copy-1"));
  expect(jobs[0].metadata.payload_html).toContain("REPRINT");
 });
 it("never automatically re-enqueues existing or uncertain print outcomes",()=>{
  const [job]=planRwReceiptQueue(receipt,scope,routes);
  for(const status of ["pending","processing","printing"])expect(assessRwPrintReplay(job,{...job,status})).toBe("reuse_existing_job");
  expect(assessRwPrintReplay(job,{...job,status:"printed"})).toBe("reuse_acknowledged_job");
  for(const status of ["failed","unknown","timeout","cancelled","unrecognized"])expect(assessRwPrintReplay(job,{...job,status})).toBe("operator_review_required");
 });
 it("keeps original identity stable across printer reassignment",()=>{
  const [original]=planRwReceiptQueue(receipt,scope,routes);
  const [replanned]=planRwReceiptQueue(receipt,scope,[{...routes[0],printerId:"replacement"}]);
  expect(replanned.idempotencyKey).toBe(original.idempotencyKey);
  expect(()=>assessRwPrintReplay(replanned,{...original,status:"printed"})).toThrow("RW_PRINT_REPLAY_CONFLICT");
 });
 it("rejects an existing key with a changed fiscal payload, geometry or printer",()=>{
  const [job]=planRwReceiptQueue(receipt,scope,routes);
  expect(()=>assessRwPrintReplay(job,{...job,status:"pending",payloadJson:{...job.payloadJson,vat_minor:178}})).toThrow("RW_PRINT_REPLAY_CONFLICT");
  expect(()=>assessRwPrintReplay(job,{...job,status:"printed",metadata:{...job.metadata,paper_width_mm:80}})).toThrow("RW_PRINT_REPLAY_CONFLICT");
  expect(()=>assessRwPrintReplay(job,{...job,status:"pending",printerId:"different"})).toThrow("RW_PRINT_REPLAY_CONFLICT");
  expect(()=>assessRwPrintReplay(job,{...job,status:"pending",payloadText:"changed"})).toThrow("RW_PRINT_REPLAY_CONFLICT");
 });
 it("rejects cross-scope, disabled or duplicate routes and mismatched payment",()=>{
  expect(()=>planRwReceiptQueue(receipt,scope,[{...routes[0],branchId:"other"}])).toThrow();
  expect(()=>planRwReceiptQueue(receipt,scope,[{...routes[0],enabled:false}])).toThrow();
  expect(()=>planRwReceiptQueue(receipt,scope,[routes[0],routes[0]])).toThrow();
  expect(()=>planRwReceiptQueue({...receipt,paidMinor:2699},scope,routes)).toThrow();
 });
});
