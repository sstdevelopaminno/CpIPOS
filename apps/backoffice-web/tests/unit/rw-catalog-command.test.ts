import {describe,it,expect} from "vitest";
import {parseRwCatalogCommand} from "../../src/lib/retail-wholesale/catalog-command";
const base={action:"create",branchId:"00000000-0000-0000-0000-000000000011",productId:null,expectedUpdatedAt:null,skuMode:"manual",sku:"000123",name:"Sample",category:"General",storePrice:"10.25",onlinePrice:"",specialPrice:null,wholesalePrice:"8",recommended:false};
const parse=(x:unknown)=>parseRwCatalogCommand(x,()=>"AUTO-123");
describe("CUSTOM RW catalogue command",()=>{
 it("retains barcode leading zeros and explicit pricing",()=>{expect(parse(base)).toMatchObject({sku:"000123",storePrice:10.25,onlinePrice:null,specialPrice:null,wholesalePrice:8});});
 it("supports auto, manual and manual-or-auto",()=>{expect(parse({...base,skuMode:"auto",sku:""}).sku).toBe("AUTO-123");expect(parse({...base,skuMode:"both",sku:""}).sku).toBe("AUTO-123");expect(parse({...base,skuMode:"both",sku:"0AB"}).sku).toBe("0AB");});
 it("rejects stock overwrites, recipe and scope injection, invalid prices",()=>{for(const x of [{...base,stockQuantity:12},{...base,ingredient_lines:[]},{...base,tenantId:base.branchId},{...base,deliveryPrice:12},{...base,onlinePrice:"1.999"},{...base,storePrice:""},{...base,sku:"x y"}])expect(()=>parse(x)).toThrow();});
 it("requires existing product revision and manual SKU on edits",()=>{expect(()=>parse({...base,action:"edit"})).toThrow();expect(parse({...base,action:"edit",productId:"00000000-0000-0000-0000-000000000041",expectedUpdatedAt:"2026-11-29T08:00:00Z"}).action).toBe("edit");});
});
