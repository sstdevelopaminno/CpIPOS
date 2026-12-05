import {describe,it,expect} from "vitest";
import {parseRwLiveCashIntent,rwCashRpcArguments,parseRwCashRpcResult,primaryRwLifecycleAllowed,rwCashWriteReleaseAllowed} from "../../src/lib/retail-wholesale/live-cash-contract";
const id=(n:number)=>"00000000-0000-0000-0000-"+String(n).padStart(12,"0"),revision="2026-12-03T06:00:00.123456Z";
const raw={requestId:id(1),priceMode:"wholesale",lines:[{productId:id(2),unit:"carton",quantity:1,revision}],expectedMinor:3150,receivedMinor:3500,policyId:id(3),policyRevision:revision};
describe("RW live cash RPC contract",()=>{
 it("locks runtime write and maps only authenticated scope plus validated intent",()=>{
  expect(rwCashWriteReleaseAllowed()).toBe(false);
  const x=parseRwLiveCashIntent(raw);
  expect(rwCashRpcArguments({tenant_id:id(4),branch_id:id(5),user_id:id(6),id:id(7)},x)).toEqual({p_tenant:id(4),p_branch:id(5),p_actor:id(6),p_session:id(7),p_request:id(1),p_lines:[{product_id:id(2),unit:"carton",quantity:1,revision}],p_expected_minor:3150,p_received_minor:3500,p_price_mode:"wholesale",p_policy:id(3),p_policy_revision:revision});
  for(const v of [{...raw,tenantId:id(9)},{...raw,receivedMinor:3149},{...raw,receivedMinor:3500.1},{...raw,lines:[{...raw.lines[0],unitPrice:1}]},{...raw,method:"transfer"}])expect(()=>parseRwLiveCashIntent(v)).toThrow();
 });
 it("requires exact paid reply; ambiguous response never confirms",()=>{
  const x=parseRwLiveCashIntent(raw),result={requestId:id(1),orderId:id(8),paidMinor:3150,changeMinor:350,duplicate:false};
  expect(parseRwCashRpcResult(result,x)).toEqual(result);
  for(const v of [null,{...result,paidMinor:3151},{...result,requestId:id(9)},{...result,duplicate:"false"},{...result,changeMinor:0}])expect(()=>parseRwCashRpcResult(v,x)).toThrow();
 });
 it("requires current explicit primary lifecycle, not fallback",()=>{
  const good={data_home:"primary",desired_data_home:"primary",lifecycle_status:"active",migration_status:"idle",access_locked:false,lock_reason:null};
  expect(primaryRwLifecycleAllowed(good)).toBe(true);
  for(const v of [null,{...good,data_home:"trial"},{...good,data_home:"archive"},{...good,migration_status:"cutover"},{...good,desired_data_home:"trial"},{...good,access_locked:true}])expect(primaryRwLifecycleAllowed(v)).toBe(false);
 });
});
