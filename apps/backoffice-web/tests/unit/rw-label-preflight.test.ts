import {describe,it,expect} from "vitest";
import {parseLabelPreflight} from "../../src/lib/retail-wholesale/label-preflight";
import {LABEL_PRESETS} from "../../src/lib/retail-wholesale/label-print";
const a="11111111-1111-4111-8111-111111111111",b="22222222-2222-4222-8222-222222222222";
const valid={requestId:a,branchId:a,printerId:b,settings:LABEL_PRESETS.roll2,items:[{productId:a,copies:3},{productId:b,copies:2}]};
describe("RW label preflight input",()=>{
 it("preserves ordered product IDs and counts, defaults row order",()=>expect(parseLabelPreflight(valid)).toMatchObject({items:valid.items,settings:{fillOrder:"row"}}));
 it("rejects scope, payload or capability injection",()=>{
  for(const input of [{...valid,tenantId:a},{...valid,html:"<script>"},{...valid,items:[{productId:a,copies:1,sku:"fake"}]},{...valid,settings:{...valid.settings,protocol:"fake"}}])expect(()=>parseLabelPreflight(input)).toThrow();
 });
 it("rejects duplicate product IDs, overflow, noninteger copies and invalid layout",()=>{
  for(const input of [{...valid,items:[{productId:a,copies:1},{productId:a,copies:1}]},{...valid,items:[{productId:a,copies:500},{productId:b,copies:1}]},{...valid,items:[{productId:a,copies:1.5}]},{...valid,settings:{...valid.settings,columns:3}},{...valid,settings:{...valid.settings,dpi:"203"}}])expect(()=>parseLabelPreflight(input)).toThrow();
 });
});
