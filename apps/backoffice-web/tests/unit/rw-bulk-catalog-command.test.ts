import {describe,it,expect} from "vitest";
import {parseRwBulkCatalog,RwBulkCatalogError} from "../../src/lib/retail-wholesale/bulk-catalog-command";
const branchId="00000000-0000-0000-0000-000000000011";
const row={skuMode:"manual",sku:"000123",name:"Sample",category:"General",storePrice:"10",onlinePrice:"",specialPrice:"",wholesalePrice:"8",recommended:false};
describe("RW bulk catalog",()=>{
 it("supports all three SKU modes and preserves leading zeros",()=>{
 let n=0;const x=parseRwBulkCatalog({branchId,rows:[row,{...row,skuMode:"auto",sku:"",name:"Auto"},{...row,skuMode:"both",sku:"",name:"Both"},{...row,skuMode:"both",sku:"000456",name:"Manual both"}]},()=>("AUTO-"+(++n)));
 expect(x.rows.map(r=>r.sku)).toEqual(["000123","AUTO-1","AUTO-2","000456"]);
 });
 it("rejects duplicate SKU and names with the row number",()=>{
 for(const [second,code] of [[{...row,name:"Other"},"RW_DUPLICATE_SKU"],[{...row,sku:"000456",name:" sample "},"RW_DUPLICATE_NAME"]] as const){
 try{parseRwBulkCatalog({branchId,rows:[row,second]},()=>"AUTO");throw Error("Expected failure");}catch(e){expect(e).toBeInstanceOf(RwBulkCatalogError);expect(e).toMatchObject({row:2,code});}
 }
 });
 it("rejects scope injection, stock edits, invalid price and excessive rows",()=>{
 for(const x of [{branchId,rows:[]},{branchId,rows:Array(51).fill(row)},{branchId,rows:[{...row,stockQuantity:1}]},{branchId,rows:[{...row,branchId}]},{branchId,rows:[{...row,storePrice:"1.234"}]}])expect(()=>parseRwBulkCatalog(x,()=>"AUTO")).toThrow();
 });
});
