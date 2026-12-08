import {describe,expect,it} from "vitest";
import {isDefinitiveMasterAppendRejection} from "@/lib/retail-wholesale/catalog-batch-client";

describe("RW master append recovery",()=>{
 it("unlocks only on authoritative duplicate rollback",()=>{
  expect(isDefinitiveMasterAppendRejection(409,"RW_DUPLICATE_SKU")).toBe(true);
  expect(isDefinitiveMasterAppendRejection(409,"RW_DUPLICATE_NAME")).toBe(true);
 });
 it("retains uncertain requests on mismatched replay, lost ACK and auth changes",()=>{
  for(const [status,code] of [[409,"RW_BATCH_CONFLICT"],[503,"RW_BATCH_UNAVAILABLE"],[403,"RW_FORBIDDEN"],[422,"RW_INVALID_CATALOG"],[500,"RW_DUPLICATE_SKU"],[409,null],[200,"RW_DUPLICATE_NAME"]] as const){
   expect(isDefinitiveMasterAppendRejection(status,code)).toBe(false);
  }
 });
});
