import {describe,it,expect} from "vitest";
import {isRecyclingUnitConversionCompatible,RECYCLING_PRICE_UNIT_LABELS,type BuiltinRecyclingPriceUnit,parseRecyclingUnitPrice,formatRecyclingUnitPrice} from "../../src/lib/recycling-price-units";
describe("Recycling material price unit editor",()=>{
 it("allows exact conversion only for identical units or weight units",()=>{
  for(const from of Object.keys(RECYCLING_PRICE_UNIT_LABELS) as BuiltinRecyclingPriceUnit[]){
   for(const to of Object.keys(RECYCLING_PRICE_UNIT_LABELS) as BuiltinRecyclingPriceUnit[]){
    expect(isRecyclingUnitConversionCompatible(from,to)).toBe(from===to||(["kg","khid","g"].includes(from)&&["kg","khid","g"].includes(to)));
   }
  }
  expect(isRecyclingUnitConversionCompatible("custom:แพ็ก","piece")).toBe(false);
  expect(isRecyclingUnitConversionCompatible("custom:แพ็ก","custom:แพ็ก")).toBe(true);
 });
 it("preserves canonical weight price",()=>{
  expect(formatRecyclingUnitPrice(parseRecyclingUnitPrice("125.50","kg"),"khid")).toBe("12.55");
 });
});
