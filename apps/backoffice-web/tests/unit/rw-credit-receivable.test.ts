import {describe,it,expect} from "vitest";
import {parseRwCreditSave,parseRwCreditFulfill,parseRwArPayment,parseRwCreditAccount,parseRwReceivable,parseRwAging} from "../../src/lib/retail-wholesale/credit-receivable";
const id="00000000-0000-0000-0000-000000000c22",member="00000000-0000-0000-0000-000000000c01",requestId="00000000-0000-0000-0000-000000000c24";
const payment={id,requestId,amountMinor:40000,method:"transfer",evidence:"Synthetic transfer 1"};
const account={memberId:member,revision:2,limitMinor:150000,termDays:30,enabled:true,outstandingMinor:60152,availableMinor:89848,checkoutEnabled:false};
const receipt={checkoutEnabled:false,receivable:{quotationId:id,memberId:member,documentNo:"SO-202612-000001",principalMinor:100152,paidMinor:40000,outstandingMinor:60152,issuedOn:"2026-12-05",dueOn:"2027-01-04",termDays:30,status:"partial",payments:[{requestId,amountMinor:40000,method:"transfer",evidence:"Synthetic transfer 1",receivedAt:"2026-12-05T01:00:00Z"}]}};
describe("RW credit and accounts receivable contracts",()=>{
 it("rejects client scope, amount override at fulfillment, negative/decimal amounts and invalid terms",()=>{
  const config={memberId:member,revision:0,limitMinor:150000,termDays:30,enabled:true};
  expect(parseRwCreditSave(config)).toEqual(config);
  for(const bad of [{...config,limitMinor:-1},{...config,limitMinor:0},{...config,termDays:0},{...config,termDays:366},{...config,tenantId:id},{...config,revision:0.5}])expect(()=>parseRwCreditSave(bad)).toThrow();
  expect(parseRwCreditFulfill({id,revision:2,evidence:"Synthetic delivery"})).toEqual({id,revision:2,evidence:"Synthetic delivery"});
  expect(()=>parseRwCreditFulfill({id,revision:2,evidence:"Synthetic delivery",amountMinor:1})).toThrow();
  expect(parseRwArPayment(payment)).toEqual(payment);
  for(const bad of [{...payment,amountMinor:0},{...payment,amountMinor:1.5},{...payment,method:"card"},{...payment,evidence:" "},{...payment,branchId:id}])expect(()=>parseRwArPayment(bad)).toThrow();
 });
 it("reconciles balance, member binding and immutable payment history",()=>{
  expect(parseRwCreditAccount(account,member).availableMinor).toBe(89848);
  expect(()=>parseRwCreditAccount({...account,availableMinor:1},member)).toThrow();
  expect(parseRwReceivable(receipt,id)?.outstandingMinor).toBe(60152);
  expect(parseRwReceivable({checkoutEnabled:false,receivable:null},id)).toBeNull();
  for(const bad of [{...receipt.receivable,outstandingMinor:1},{...receipt.receivable,payments:[]},{...receipt.receivable,payments:[...receipt.receivable.payments,...receipt.receivable.payments]},{...receipt.receivable,dueOn:"2026-02-30"},{...receipt.receivable,status:"paid"}])expect(()=>parseRwReceivable({...receipt,receivable:bad},id)).toThrow();
 });
 it("validates complete branch totals and fills empty aging buckets",()=>{
  const report={checkoutEnabled:false,asOf:"2026-12-05",outstandingMinor:60152,openCount:1,buckets:{current:{amountMinor:60152,count:1}},items:[{quotationId:id,memberId:member,documentNo:"SO-202612-000001",dueOn:"2027-01-04",outstandingMinor:60152,bucket:"current"}]};
  expect(parseRwAging(report).buckets.map(b=>b.amountMinor)).toEqual([60152,0,0,0,0]);
  expect(()=>parseRwAging({...report,outstandingMinor:1})).toThrow();
  expect(()=>parseRwAging({...report,items:[]})).toThrow();
 });
});
