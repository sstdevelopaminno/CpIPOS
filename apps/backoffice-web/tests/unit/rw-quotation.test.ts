import {describe,it,expect} from "vitest";
import {parseRwQuotationCreate,parseRwQuotationConvert} from "../../src/lib/retail-wholesale/quotation";
const id="00000000-0000-0000-0000-000000000c22",product="00000000-0000-0000-0000-000000000041",policy="00000000-0000-0000-0000-000000000c21";
const input={id,memberId:null,promotionRevision:1,priceMode:"wholesale",policyId:policy,policyRevision:1,validDays:7,terms:"เงินสด",lines:[{product_id:product,unit:"carton",quantity:2,revision:"2026-12-05T00:00:00Z"}]};
describe("RW quotation contract",()=>{
 it("accepts versioned product and policy with no tender",()=>{expect(parseRwQuotationCreate(input)).toEqual(input);expect(parseRwQuotationConvert({id})).toBe(id);});
 it("rejects client prices, VAT, group, tender or scope overrides",()=>{
  for(const extra of [{expectedMinor:100},{vat:7},{groupId:"vip"},{tenantId:id},{tender:{}},{stockReserved:true}])expect(()=>parseRwQuotationCreate({...input,...extra})).toThrow();
  expect(()=>parseRwQuotationConvert({id,paymentRecorded:true})).toThrow();
 });
 it("rejects invalid expiry, duplicate lines, stale shape and overlong terms",()=>{
  for(const invalid of [{...input,validDays:0},{...input,validDays:31},{...input,validDays:1.5},{...input,terms:"a".repeat(501)},{...input,lines:[]},{...input,lines:[...input.lines,...input.lines]},{...input,lines:[{...input.lines[0],quantity:0}]},{...input,policyRevision:0}])expect(()=>parseRwQuotationCreate(invalid)).toThrow();
 });
});
