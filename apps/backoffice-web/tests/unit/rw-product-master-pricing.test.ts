import {describe,expect,it} from "vitest";
import {buildRwMasterSave,findRwProductSku,initialRwPricingDraft,quoteRwPricingDraft,validateRwPricingDraft,type RwMasterRule} from "../../src/lib/retail-wholesale/product-master-pricing";
const rule:RwMasterRule={id:"00000000-0000-0000-0000-000000000041",sku:"000123",name:"Synthetic product",retailMinor:2500,wholesaleMinor:2300,minimum:6,pack:6,carton:24,revision:"2026-12-05T00:00:00Z"};
const draft={pack:"6",carton:"24",tiers:[{minimum:"48",price:"20.50"},{minimum:"6",price:"23"},{minimum:"24",price:"22.00"}]};
describe("RW product master pricing workspace",()=>{
 it("selects exact SKU, preserves leading zeros and rejects ambiguous or partial matches",()=>{
  expect(findRwProductSku([rule]," 000123 ")).toBe(rule);
  expect(()=>findRwProductSku([rule],"123")).toThrow("RW_SKU_NOT_FOUND");
  expect(()=>findRwProductSku([rule,{...rule,id:"other"}],"000123")).toThrow("RW_AMBIGUOUS_SKU");
  expect(()=>findRwProductSku([rule],"000 123")).toThrow("RW_INVALID_SKU");
 });
 it("selects the highest applicable threshold after unit conversion and never discounts retail mode",()=>{
  expect(quoteRwPricingDraft(rule,draft,"piece","5","wholesale")).toMatchObject({baseQuantity:5,unitPriceSatang:2500,appliedTier:null,lineTotalSatang:12500});
  expect(quoteRwPricingDraft(rule,draft,"pack","1","wholesale")).toMatchObject({baseQuantity:6,unitPriceSatang:2300,appliedTier:6,lineTotalSatang:13800});
  expect(quoteRwPricingDraft(rule,draft,"carton","1","wholesale")).toMatchObject({baseQuantity:24,unitPriceSatang:2200,appliedTier:24,lineTotalSatang:52800});
  expect(quoteRwPricingDraft(rule,draft,"carton","2","wholesale")).toMatchObject({baseQuantity:48,unitPriceSatang:2050,appliedTier:48,lineTotalSatang:98400});
  expect(quoteRwPricingDraft(rule,draft,"carton","2","retail")).toMatchObject({baseQuantity:48,unitPriceSatang:2500,appliedTier:null,lineTotalSatang:120000});
 });
 it("rejects duplicate thresholds, increases, excess prices, fractional units, missing units and precision loss",()=>{
  expect(()=>validateRwPricingDraft(2500,{...draft,tiers:[{minimum:"6",price:"22"},{minimum:"6",price:"21"}]})).toThrow("RW_DUPLICATE_TIER");
  expect(()=>validateRwPricingDraft(2500,{...draft,tiers:[{minimum:"6",price:"21"},{minimum:"24",price:"22"}]})).toThrow("RW_TIER_PRICE_INCREASE");
  for(const price of ["25.01","1.001","0","1e1"])expect(()=>validateRwPricingDraft(2500,{...draft,tiers:[{minimum:"6",price}]})).toThrow();
  for(const pack of ["0","1.5","1e2","1000000000"])expect(()=>validateRwPricingDraft(2500,{...draft,pack})).toThrow();
  expect(()=>quoteRwPricingDraft(rule,{...draft,pack:""},"pack","1","wholesale")).toThrow("rw_unknown_unit");
  expect(()=>quoteRwPricingDraft(rule,draft,"piece","1.5","retail")).toThrow();
  expect(()=>validateRwPricingDraft(2500,{...draft,tiers:Array.from({length:9},(_,i)=>({minimum:String(i+1),price:"20"}))})).toThrow();
 });
 it("round trips single-tier config with exact revision and blocks silently truncated multi-tier writes",()=>{
  expect(buildRwMasterSave(rule,initialRwPricingDraft(rule))).toEqual({productId:rule.id,revision:rule.revision,pack:6,carton:24,minimum:6,wholesaleMinor:2300});
  expect(buildRwMasterSave(rule,{pack:"",carton:"",tiers:[]})).toMatchObject({pack:null,carton:null,minimum:null,wholesaleMinor:null});
  expect(()=>buildRwMasterSave(rule,draft)).toThrow("RW_MULTI_TIER_DRAFT_ONLY");
  expect(()=>buildRwMasterSave({...rule,revision:undefined},initialRwPricingDraft(rule))).toThrow("RW_INVALID_REVISION");
 });
});
