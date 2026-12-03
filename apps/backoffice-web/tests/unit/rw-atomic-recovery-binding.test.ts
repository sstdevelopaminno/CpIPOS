import {describe,it,expect} from "vitest";
import {parseRwAtomicStatus,parseRwAckInput,parseRwAcknowledgement,parseRwRegistration,rwAtomicRecoveryReleaseAllowed} from "../../src/lib/retail-wholesale/live-reconciliation";
import {beginRwCash,readRwCashJournal,clearRwCashAfterServerAck} from "../../src/lib/retail-wholesale/checkout-recovery";
const id=(n:number)=>"00000000-0000-0000-0000-"+String(n).padStart(12,"0");
const expected={requestId:id(1),orderId:id(2),paidMinor:3150,receivedMinor:3500,changeMinor:350},ack={...expected,status:"acknowledged_paid",resolvedAt:"2026-12-04T00:00:00Z",duplicate:false};
describe("RW atomic recovery binding",()=>{
 it("requires explicit audited result and preserves release lock",()=>{
  expect(rwAtomicRecoveryReleaseAllowed()).toBe(false);
  expect(parseRwAckInput(expected)).toEqual(expected);
  expect(parseRwAcknowledgement(ack,expected)).toMatchObject(ack);
  for(const r of [{...ack,status:"snapshot_paid"},{...ack,orderId:id(3)},{...ack,resolvedAt:null},{...ack,changeMinor:349}])expect(()=>parseRwAcknowledgement(r,expected)).toThrow();
  expect(parseRwAtomicStatus({status:"registered_unknown",requestId:id(1)},id(1)).status).toBe("registered_unknown");
  expect(()=>parseRwRegistration({requestId:id(3),registered:true,duplicate:false},id(1))).toThrow();
 });
 it("never clears pending journal on observational or mismatched evidence",()=>{
  const map=new Map<string,string>(),storage={getItem:(k:string)=>map.get(k)??null,setItem:(k:string,v:string)=>{map.set(k,v);},removeItem:(k:string)=>{map.delete(k);}};
  const revision="2026-12-03T06:00:00Z",intent={requestId:id(1),priceMode:"wholesale",lines:[{productId:id(3),unit:"carton",quantity:1,revision}],expectedMinor:3150,receivedMinor:3500,policyId:id(4),policyRevision:revision};
  beginRwCash(storage,"a".repeat(64),intent,true,null);
  expect(()=>clearRwCashAfterServerAck(storage,expected,{...ack,status:"snapshot_paid"})).toThrow();
  expect(readRwCashJournal(storage)?.intent.requestId).toBe(id(1));
  expect(()=>clearRwCashAfterServerAck(storage,{...expected,requestId:id(9)},{...ack,requestId:id(9)})).toThrow();
  expect(readRwCashJournal(storage)?.intent.requestId).toBe(id(1));
  clearRwCashAfterServerAck(storage,expected,ack);expect(readRwCashJournal(storage)).toBeNull();
 });
});
