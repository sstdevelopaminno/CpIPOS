import {describe,it,expect} from "vitest";
import {parseRwCatalogCommand} from "../../src/lib/retail-wholesale/catalog-command";
const base={action:"create",branchId:"00000000-0000-0000-0000-000000000011",productId:null,expectedUpdatedAt:null,skuMode:"manual",sku:"000123",name:"Sample",category:"General",storePrice:"10.25",onlinePrice:"",specialPrice:null,wholesalePrice:"8",recommended:false};
const parse=(x:unknown)=>parseRwCatalogCommand(x,()=>"AUTO-123");
describe("CUSTOM RW catalogue command",()=>{
 it("accepts explicit reference cost for create and edit, never inventory cost",()=>{expect(parse({...base,referenceCost:"0"}).referenceCost).toBe(0);expect(parse({...base,action:"edit",productId:"00000000-0000-0000-0000-000000000041",expectedUpdatedAt:"2026-12-15T08:00:00Z",referenceCost:"12.50"}).referenceCost).toBe(12.5);for(const referenceCost of ["","-1","2.001","10000000000",null,1])expect(()=>parse({...base,referenceCost})).toThrow();expect(parse(base)).not.toHaveProperty("referenceCost");expect(()=>parse({...base,avg_unit_cost:1})).toThrow();});
 it("retains barcode leading zeros and explicit pricing",()=>{expect(parse(base)).toMatchObject({sku:"000123",storePrice:10.25,onlinePrice:null,specialPrice:null,wholesalePrice:8});});
 it("supports auto, manual and manual-or-auto",()=>{expect(parse({...base,skuMode:"auto",sku:""}).sku).toBe("AUTO-123");expect(parse({...base,skuMode:"both",sku:""}).sku).toBe("AUTO-123");expect(parse({...base,skuMode:"both",sku:"0AB"}).sku).toBe("0AB");});
 it("rejects stock overwrites, recipe and scope injection, invalid prices",()=>{for(const x of [{...base,stockQuantity:12},{...base,ingredient_lines:[]},{...base,tenantId:base.branchId},{...base,deliveryPrice:12},{...base,onlinePrice:"1.999"},{...base,storePrice:""},{...base,sku:"x y"}])expect(()=>parse(x)).toThrow();});
 it("requires existing product revision and manual SKU on edits",()=>{expect(()=>parse({...base,action:"edit"})).toThrow();expect(parse({...base,action:"edit",productId:"00000000-0000-0000-0000-000000000041",expectedUpdatedAt:"2026-11-29T08:00:00Z"}).action).toBe("edit");});
});

it("preserves each reported SKU exactly on create and barcode edit, including leading zeros",()=>{
 for(const sku of ["8857123720924","8852600206144","8852600408166","8852600509184","8857126549270","8852600307155","8857123720764","8858794000896","8851302012268","8857123720771","8857126511062","07380002","8857123720016","07380007","07380013","8858794001602","8852600712263","8852600612204"]){
  expect(parse({...base,sku}).sku).toBe(sku);
  expect(parse({...base,sku,action:"edit",skuEdit:true,productId:"00000000-0000-0000-0000-000000000041",expectedUpdatedAt:"2026-11-29T08:00:00Z"}).sku).toBe(sku);
 }
});
