import {describe,it,expect} from "vitest";
import {parseRwMemberSearch,parseRwMemberSearchResults} from "../../src/lib/retail-wholesale/promotion-persistence";
const member={id:"00000000-0000-0000-0000-000000000c01",name:"Synthetic VIP",phoneLast4:"1234"};
describe("RW scoped customer lookup contract",()=>{
 it("normalizes explicit name or exact phone search while keeping the phone string",()=>{
  expect(parseRwMemberSearch({kind:"name",query:" สมชาย "})).toEqual({kind:"name",query:"สมชาย"});
  expect(parseRwMemberSearch({kind:"phone",query:"0000001234"})).toEqual({kind:"phone",query:"0000001234"});
  for(const input of [{kind:"phone",query:"12"},{kind:"phone",query:"000-000-1234"},{kind:"name",query:" "},{kind:"name",query:"a".repeat(81)},{kind:"name",query:"VIP",tenantId:"other"},{kind:"all",query:"VIP"}])expect(()=>parseRwMemberSearch(input)).toThrow();
 });
 it("allows only bounded masked results, rejects full phone and duplicate member IDs",()=>{
  expect(parseRwMemberSearchResults([member])).toEqual([member]);
  for(const input of [[{...member,phone:"0000001234"}],[{...member,phoneLast4:"0000001234"}],[member,member],[{...member,id:"invalid"}],Array.from({length:21},()=>member)])expect(()=>parseRwMemberSearchResults(input)).toThrow();
 });
});
