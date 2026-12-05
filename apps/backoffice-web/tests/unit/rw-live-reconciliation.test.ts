import {describe,it,expect} from "vitest";
import {parseRwReconciliationRequest,reconcileRwObservation,parseRwObservedStatus,chooseRwWorkspace,rwExclusiveCashAllowed,rwExclusiveRouteReleaseAllowed} from "../../src/lib/retail-wholesale/live-reconciliation";
const id=(n:number)=>"00000000-0000-0000-0000-"+String(n).padStart(12,"0");
const scope={tenantId:id(1),branchId:id(2),actorId:id(3),deviceId:id(4)},request=id(5),order=id(6),session=id(7),shift=id(8),base={tenant_id:scope.tenantId,branch_id:scope.branchId},group="rw-live-cash:"+request;
const q={...base,request_id:request,order_id:order,actor_id:scope.actorId,device_id:scope.deviceId,session_id:session,shift_id:shift,vat_mode:"disabled",vat_minor:0,gross_minor:3150,net_minor:3150,discount_minor:0,payable_minor:3150};
const t={...base,request_id:request,payment_group_key:group,cash_minor:3150,transfer_minor:0,received_minor:3500,change_minor:350};
const o={...base,id:order,request_id:"rw-live:"+request,status:"completed",cashier_user_id:scope.actorId,pos_session_id:session,shift_id:shift,grand_total:"31.50",paid_total:31.5,tax_total:0,cash_received:35,change_amount:3.5};
const pay={...base,order_id:order,status:"paid",method:"cash",request_group_id:group,pos_session_id:session,shift_id:shift,amount:31.5};
describe("RW reconciliation and exclusive routing",()=>{
 it("reads a matching historical session without reusing that session to write",()=>{
  const x=reconcileRwObservation(scope,request,q,t,o,[pay]);
  expect(x).toEqual({status:"observed_paid",requestId:request,orderId:order,paidMinor:3150,receivedMinor:3500,changeMinor:350});
  expect(parseRwObservedStatus(x,request)).toEqual(x);
 });
 it("does not expose another tenant, branch, actor, device or absent request",()=>{
  for(const bad of [null,{...q,tenant_id:id(9)},{...q,branch_id:id(9)},{...q,actor_id:id(9)},{...q,device_id:id(9)},{...q,request_id:id(9)}])expect(reconcileRwObservation(scope,request,bad,t,o,[pay])).toEqual({status:"unknown",requestId:request});
 });
 it("never labels incomplete, voided, split, duplicated or inconsistent records as paid",()=>{
  for(const x of [reconcileRwObservation(scope,request,q,null,o,[pay]),reconcileRwObservation(scope,request,q,t,{...o,status:"cancelled"},[pay]),reconcileRwObservation(scope,request,q,{...t,change_minor:1},o,[pay]),reconcileRwObservation(scope,request,q,t,o,[pay,pay]),reconcileRwObservation(scope,request,q,t,o,[{...pay,status:"refunded"}]),reconcileRwObservation(scope,request,q,t,o,[{...pay,amount:30}]),reconcileRwObservation(scope,request,q,t,o,[{...pay,tenant_id:id(9)}])])expect(x).toEqual({status:"review_required",requestId:request});
 });
 it("validates exact lookup and response; no user supplied tenant or actor",()=>{
  expect(parseRwReconciliationRequest({requestId:request})).toEqual({requestId:request});
  expect(()=>parseRwReconciliationRequest({requestId:request,tenantId:id(9)})).toThrow();
  expect(()=>parseRwObservedStatus({status:"observed_paid",requestId:request,orderId:order,paidMinor:3150,receivedMinor:3500,changeMinor:1},request)).toThrow();
 });
 it("keeps both activation gates off and denies rather than falling back in selected exclusive mode",()=>{
  expect(rwExclusiveRouteReleaseAllowed()).toBe(false);expect(rwExclusiveCashAllowed()).toBe(false);
  expect(chooseRwWorkspace({exclusive:false,enrolled:true,authorized:true,cashWriter:true})).toBe("legacy");
  expect(chooseRwWorkspace({exclusive:true,enrolled:false,authorized:true,cashWriter:true})).toBe("legacy");
  expect(chooseRwWorkspace({exclusive:true,enrolled:true,authorized:false,cashWriter:true})).toBe("denied");
  expect(chooseRwWorkspace({exclusive:true,enrolled:true,authorized:true,cashWriter:false})).toBe("rw_readonly");
  expect(chooseRwWorkspace({exclusive:true,enrolled:true,authorized:true,cashWriter:true})).toBe("rw_cash");
 });
});
