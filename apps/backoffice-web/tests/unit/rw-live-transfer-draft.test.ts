import {describe,it,expect} from "vitest";
import {parseLiveTransferDraft,parseLiveReconciliation} from "../../src/lib/retail-wholesale/live-transfer-draft";
const id="00000000-0000-0000-0000-000000000001";
describe("live transfer draft only",()=>{
 const input={action:"create_draft",requestId:id,warehouseId:id,lines:[{sku:"A",quantity:1}]};
 it("rejects caller scope, execution and duplicate SKU",()=>{expect(parseLiveTransferDraft(input).lines).toEqual(input.lines);for(const v of [{...input,branchId:id},{...input,action:"dispatch"},{...input,lines:[...input.lines,...input.lines]},{...input,lines:[{sku:"A",quantity:1.1}]},{...input,lines:[{sku:"A",quantity:1,cost:0}]}])expect(()=>parseLiveTransferDraft(v)).toThrow();});
 it("does not claim finance verification",()=>{expect(parseLiveReconciliation({status:"WAREHOUSE_LEDGER_MATCHED",gl_verified:true})).toBeNull();});
});
