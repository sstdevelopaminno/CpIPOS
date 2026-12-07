import {describe,it,expect} from "vitest";
import {addRwSaleUnit,scanRwSaleSku} from "../../src/lib/retail-wholesale/barcode-sales";
import {quoteCart,type CartLine} from "../../src/lib/retail-wholesale/sales-preview";
const p={id:"00000000-0000-0000-0000-000000000041",sku:"000456",name:"Fixture",retailMinor:2500,wholesaleMinor:2300,minimum:6,pack:6,carton:24,tiers:[{minBaseUnits:6,unitPriceSatang:2300},{minBaseUnits:24,unitPriceSatang:2200},{minBaseUnits:48,unitPriceSatang:2050}]};
describe("RW barcode sales",()=>{
 it("scans one base piece, preserves SKU zeros and reprices all units after threshold",()=>{
  let cart:CartLine[]=[];
  for(let n=0;n<6;n++)cart=scanRwSaleSku([p],cart,"000456","wholesale");
  expect(cart).toEqual([{productId:p.id,unit:"piece",quantity:6}]);
  expect(quoteCart([p],cart).totalMinor).toBe(13800);
  expect(()=>scanRwSaleSku([p],cart,"456","wholesale")).toThrow("RW_SKU_NOT_FOUND");
  expect(()=>scanRwSaleSku([p,{...p,id:"other"}],cart,"000456","wholesale")).toThrow("RW_AMBIGUOUS_SKU");
 });
 it("combines cartons, calculates the 48 piece tier and refuses a conflicting unit",()=>{
  const a=addRwSaleUnit([p],[],p.id,"carton",1,"wholesale");
  const b=addRwSaleUnit([p],a,p.id,"carton",1,"wholesale");
  expect(quoteCart([p],b).lines[0]).toMatchObject({baseQuantity:48,unitPriceSatang:2050,lineTotalSatang:98400});
  expect(()=>scanRwSaleSku([p],b,"000456","wholesale")).toThrow("RW_MIXED_SALE_UNIT");
  expect(()=>addRwSaleUnit([p],b,p.id,"carton",999999999,"wholesale")).toThrow();
  expect(quoteCart([p],b,"retail").totalMinor).toBe(120000);
 });
});
