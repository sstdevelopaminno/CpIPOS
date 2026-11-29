import {describe,it,expect} from "vitest";
import {parseApCommand} from "../../src/lib/retail-wholesale/ap-command";
const id="00000000-0000-0000-0000-000000000001";
const match={action:"match_invoice",requestId:id,orderId:id,invoiceNo:" INV-1 ",invoiceDate:"2026-11-29",dueDate:"2026-12-29",terms:"credit",evidenceRef:"synthetic-1",receiptIds:[id],netMinor:300};
describe("RW AP command boundary",()=>{
 it("normalizes invoice inputs",()=>expect(parseApCommand(match)).toMatchObject({invoiceNo:"INV-1",netMinor:300}));
 it("rejects scope, VAT, approval and posting overrides",()=>{for(const key of ["tenantId","branchId","actorId","taxMinor","posted","approved"])expect(()=>parseApCommand({...match,[key]:0})).toThrow();});
 it("rejects duplicate receipts, invalid dates, cash terms with delayed due date",()=>{for(const r of [{receiptIds:[id,id]},{dueDate:"2026-02-30"},{terms:"cash"},{netMinor:1.2},{evidenceRef:"x"}])expect(()=>parseApCommand({...match,...r})).toThrow();});
 it("accepts proposal only, not a payment or bank verification",()=>{const p={action:"propose_payment",requestId:id,invoiceId:id,amountMinor:100,method:"cash",evidenceRef:"synthetic-1"};expect(parseApCommand(p)).toEqual(p);expect(()=>parseApCommand({...p,verified:true})).toThrow();});
});
