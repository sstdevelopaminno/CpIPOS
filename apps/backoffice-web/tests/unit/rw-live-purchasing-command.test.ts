import {describe,it,expect} from "vitest";
import {parseLivePurchasingCommand} from "../../src/lib/retail-wholesale/live-purchasing-command";
describe("live master and PO boundary",()=>{
 const id="00000000-0000-0000-0000-000000000001";
 it("accepts master data only with strict shape",()=>{expect(parseLivePurchasingCommand({action:"create_warehouse",requestId:id,code:"MAIN",name:"Warehouse"}).action).toBe("create_warehouse");expect(()=>parseLivePurchasingCommand({action:"register_sku",warehouseId:id,code:"A",quantity:100})).toThrow();expect(()=>parseLivePurchasingCommand({action:"create_warehouse",requestId:id,code:"MAIN",name:"Warehouse",tenantId:id})).toThrow();});
 it("requires evidence and rejects caller cost or scope",()=>{const x={action:"receive_line",requestId:id,orderId:id,lineId:id,quantity:1};expect(()=>parseLivePurchasingCommand(x)).toThrow();expect(parseLivePurchasingCommand({...x,evidenceRef:"DELIVERY-123"})).toEqual({...x,evidenceRef:"DELIVERY-123"});expect(()=>parseLivePurchasingCommand({...x,evidenceRef:"short"})).toThrow();expect(()=>parseLivePurchasingCommand({...x,evidenceRef:"DELIVERY-123",unit_net_minor:10})).toThrow();});
});
