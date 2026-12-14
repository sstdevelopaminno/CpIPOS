import {expect,it} from "vitest";
import {classifySkuConflict,isSkuConflictCandidate,exactSkuLikePattern} from "@/lib/retail-wholesale/catalog-sku-conflict";
const row={id:"existing",sku:"07380002",name:"Existing item",is_active:true,deleted_at:null};
it("requires exact scoped evidence before calling a failed write a duplicate SKU",()=>{
 expect(isSkuConflictCandidate({code:"23505",message:"different unique constraint"})).toBe(true);
 expect(isSkuConflictCandidate({message:"RW_DUPLICATE_NAME"})).toBe(false);
 expect(classifySkuConflict(row.sku,null,[]).code).toBe("RW_SKU_CONFLICT_UNVERIFIED");
 expect(classifySkuConflict(row.sku,null,[row]).existingProduct).toEqual({sku:row.sku,name:row.name,active:true});
 expect(classifySkuConflict(row.sku,row.id,[row]).code).toBe("RW_SKU_CONFLICT_UNVERIFIED");
 expect(classifySkuConflict("7380002",null,[row]).code).toBe("RW_SKU_CONFLICT_UNVERIFIED");
 expect(classifySkuConflict(row.sku,null,[{...row,deleted_at:"now"}]).existingProduct?.active).toBe(false);
 expect(classifySkuConflict(row.sku,null,[row],true).code).toBe("RW_CATALOG_UNAVAILABLE");
 expect(classifySkuConflict("AB_C",null,[{...row,sku:"ab_c"}]).code).toBe("RW_DUPLICATE_SKU");
 expect(exactSkuLikePattern("AB_C")).toBe("AB\\_C");
});
