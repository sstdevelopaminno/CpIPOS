import {describe,it,expect} from "vitest";
import {parseRwLiveWarehouseSummary,formatWarehouseMinor} from "../../src/lib/retail-wholesale/live-warehouse-summary";
describe("live warehouse read-only summary",()=>{
 it("never substitutes zero for an unenrolled branch",()=>{const x={enrolled:false,transactions_enabled:false,warehouses:null,branch_documents:null};expect(parseRwLiveWarehouseSummary(x)).toEqual(x);expect(parseRwLiveWarehouseSummary({...x,warehouses:[]})).toBeNull();expect(parseRwLiveWarehouseSummary({...x,transactions_enabled:true})).toBeNull();});
 it("preserves exact carrying value strings",()=>{const x={enrolled:true,transactions_enabled:false,warehouses:[{id:"w",code:"A",name:"A",active:true,sku_count:"1",carrying_minor:"999999999999999999"}],branch_documents:{purchase_orders:"0",supplier_invoices:"0",incoming_transfers:"0"}};expect(parseRwLiveWarehouseSummary(x)).toEqual(x);expect(formatWarehouseMinor("999999999999999999")).toBe("9,999,999,999,999,999.99");});
});
