import {describe,expect,it,vi} from "vitest";
import {dispatchMobileTransaction,mobileCounterWriteReleaseAllowed,parseMobileTransaction} from "../../src/lib/retail-wholesale/mobile-transaction-contract";
const id=(n:number)=>"00000000-0000-0000-0000-"+String(n).padStart(12,"0");
const scope={tenant_id:id(1),branch_id:id(2),user_id:id(3),id:id(4),shift_id:id(5),device_id:id(6)};
const requestId=id(7),orderId=id(8),revision="2026-12-03T06:00:00Z";
const input={requestId,priceMode:"wholesale",lines:[{productId:id(9),unit:"piece",quantity:2,revision}],expectedMinor:1840,receivedMinor:2000,policyId:id(10),policyRevision:revision};
const checkout={action:"checkout",input};
const registration={data:{registered:true,requestId,duplicate:false},error:null};
const paid={requestId,orderId,paidMinor:1840,receivedMinor:2000,changeMinor:160};
describe("isolated mobile transaction binding",()=>{
 it("cannot activate by configuration alone",()=>expect(mobileCounterWriteReleaseAllowed()).toBe(false));
 it("registers durable intent before calling canonical writer with server scope",async()=>{
  const rpc=vi.fn().mockResolvedValueOnce(registration).mockResolvedValueOnce({data:{...paid,duplicate:false},error:null});
  expect(await dispatchMobileTransaction(scope,checkout,rpc)).toMatchObject({orderId,paidMinor:1840,changeMinor:160});
  expect(rpc.mock.calls.map(c=>c[0])).toEqual(["rw_cash_register_intent_v1","rw_checkout_cash_v1"]);
  expect(rpc.mock.calls[0][1]).toMatchObject({p_tenant:scope.tenant_id,p_branch:scope.branch_id,p_actor:scope.user_id,p_session:scope.id,p_request:requestId,p_expected_minor:1840,p_price_mode:"wholesale"});
  expect(rpc.mock.calls[1][1]).toEqual(rpc.mock.calls[0][1]);
 });
 it("does not dispatch if registration is uncertain",async()=>{
  const rpc=vi.fn().mockResolvedValue({error:{code:"timeout"},data:null});
  await expect(dispatchMobileTransaction(scope,checkout,rpc)).rejects.toMatchObject({code:"mobile_transaction_result_unknown"});
  expect(rpc).toHaveBeenCalledTimes(1);
 });
 it("does not retry or call fallback on writer uncertainty",async()=>{
  const rpc=vi.fn().mockResolvedValueOnce(registration).mockRejectedValueOnce(new Error("timeout"));
  await expect(dispatchMobileTransaction(scope,checkout,rpc)).rejects.toMatchObject({code:"mobile_transaction_result_unknown"});
  expect(rpc).toHaveBeenCalledTimes(2);
 });
 it("rejects injected tenant or shift scope and invalid cash",async()=>{
  const rpc=vi.fn();
  for(const raw of [{...checkout,input:{...input,tenantId:id(99)}},{action:"close",input:{actualMinor:100,shiftId:id(99)}},{action:"close",input:{actualMinor:1.5}}]){
   await expect(dispatchMobileTransaction(scope,raw,rpc)).rejects.toMatchObject({status:422});
  }
  expect(rpc).not.toHaveBeenCalled();
 });
 it("status reads and acknowledgement never dispatch checkout",async()=>{
  const rpc=vi.fn().mockResolvedValueOnce({data:{...paid,status:"snapshot_paid"},error:null}).mockResolvedValueOnce({data:{...paid,status:"acknowledged_paid",resolvedAt:revision,duplicate:false},error:null});
  expect(await dispatchMobileTransaction(scope,{action:"status",input:{requestId}},rpc)).toMatchObject({status:"snapshot_paid"});
  expect(await dispatchMobileTransaction(scope,{action:"ack",input:paid},rpc)).toMatchObject({status:"acknowledged_paid"});
  expect(rpc.mock.calls.map(c=>c[0])).toEqual(["rw_cash_reconcile_atomic_v1","rw_cash_ack_paid_v1"]);
 });
 it("pending recovery allows only one scoped unresolved intent",async()=>{
  const item={requestId,createdAt:revision};
  const rpc=vi.fn().mockResolvedValueOnce({data:[item],error:null}).mockResolvedValueOnce({data:[item,item],error:null});
  expect(await dispatchMobileTransaction(scope,{action:"pending",input:{}},rpc)).toEqual([item]);
  await expect(dispatchMobileTransaction(scope,{action:"pending",input:{}},rpc)).rejects.toMatchObject({status:503});
 });
 it("close verifies exact server receipt and refuses mismatched shift or amount",async()=>{
  const receipt={closed:true,readOnly:false,shiftId:scope.shift_id,openingMinor:10000,cashSalesMinor:1840,expectedMinor:11840,actualMinor:11840,differenceMinor:0,saleCount:1,cashMatches:true,closedAt:revision};
  const rpc=vi.fn().mockResolvedValueOnce({data:receipt,error:null}).mockResolvedValueOnce({data:{...receipt,shiftId:id(99)},error:null}).mockResolvedValueOnce({data:{...receipt,actualMinor:11839},error:null});
  const raw={action:"close",input:{actualMinor:11840}};
  expect(await dispatchMobileTransaction(scope,raw,rpc)).toMatchObject({closed:true,expectedMinor:11840,shiftId:scope.shift_id});
  expect(rpc.mock.calls[0]).toEqual(["rw_mobile_atomic_close_v1",{p_tenant:scope.tenant_id,p_branch:scope.branch_id,p_actor:scope.user_id,p_session:scope.id,p_actual_minor:11840}]);
  await expect(dispatchMobileTransaction(scope,raw,rpc)).rejects.toMatchObject({status:503});
  await expect(dispatchMobileTransaction(scope,raw,rpc)).rejects.toMatchObject({status:503});
 });

 it("recovers historical close by read-only RPC, never by resending close",async()=>{
  const evidence={status:"closed",closed:true,readOnly:true,shiftId:scope.shift_id,openingMinor:10000,cashSalesMinor:1840,expectedMinor:11840,actualMinor:11840,differenceMinor:0,saleCount:1,cashMatches:true,closedAt:revision};
  const rpc=vi.fn().mockResolvedValueOnce({data:evidence,error:null}).mockResolvedValueOnce({data:{status:"unknown",readOnly:true,shiftId:scope.shift_id},error:null}).mockResolvedValueOnce({data:{...evidence,shiftId:id(99)},error:null});
  const raw={action:"close_status",input:{}};
  expect(await dispatchMobileTransaction(scope,raw,rpc)).toMatchObject({status:"closed",readOnly:true,actualMinor:11840});
  expect(await dispatchMobileTransaction(scope,raw,rpc)).toEqual({status:"unknown",readOnly:true,shiftId:scope.shift_id});
  await expect(dispatchMobileTransaction(scope,raw,rpc)).rejects.toMatchObject({status:503});
  expect(rpc.mock.calls).toEqual(Array.from({length:3},()=>["rw_mobile_close_receipt_v1",{p_tenant:scope.tenant_id,p_branch:scope.branch_id,p_actor:scope.user_id,p_session:scope.id,p_shift:scope.shift_id}]));
  expect(()=>parseMobileTransaction({action:"close_status",input:{shiftId:id(99)}})).toThrow();
 });
 it("rejects unexpected action and body",()=>{
  expect(()=>parseMobileTransaction({action:"refund",input:{}})).toThrow();
  expect(()=>parseMobileTransaction({action:"pending",input:{},branchId:id(99)})).toThrow();
 });
});
