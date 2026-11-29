import {describe,it,expect} from "vitest";
import {parseProcurementCommand,bahtToPositiveMinor} from "../../src/lib/retail-wholesale/procurement-command";
const id="00000000-0000-0000-0000-000000000001";
const po={action:"create_order",requestId:id,orderNo:" PO-1 ",supplierId:id,warehouseId:id,lines:[{sku:" A ",quantity:3,unit_net_minor:333}]};
describe("RW procurement input",()=>{
 it("normalizes explicit permitted inputs",()=>expect(parseProcurementCommand(po)).toMatchObject({orderNo:"PO-1",lines:[{sku:"A",quantity:3,unit_net_minor:333}]}));
 it("rejects browser scope, role or total overrides",()=>{for(const key of ["tenantId","branchId","actorId","approvedBy","totalMinor","currency"])expect(()=>parseProcurementCommand({...po,[key]:id})).toThrow();});
 it("rejects duplicate SKU, fractions, overflow, empty PO",()=>{for(const lines of [[],[po.lines[0],po.lines[0]],[{sku:"A",quantity:1.5,unit_net_minor:1}],[{sku:"A",quantity:99999999999999,unit_net_minor:2}],[{sku:"A",quantity:1,unit_net_minor:0}]])expect(()=>parseProcurementCommand({...po,lines})).toThrow();});
 it("accepts quantity-only receiving and rejects client cost",()=>{const r={action:"receive_line",requestId:id,orderId:id,lineId:id,quantity:2};expect(parseProcurementCommand(r)).toEqual(r);expect(()=>parseProcurementCommand({...r,cost:0})).toThrow();});
 it("converts THB without floating point rounding",()=>{expect(bahtToPositiveMinor("3.33")).toBe(333);expect(bahtToPositiveMinor("0.01")).toBe(1);for(const v of ["","0","1.001","-1","1e2","1,000"])expect(()=>bahtToPositiveMinor(v)).toThrow();});
});
