import {describe,it,expect,vi} from "vitest";
import {executeOpticalCashTenderCandidate} from "../../src/lib/optical/optical-cash-tender-api";
const input={tenantId:"t",branchId:"b",actorId:"a",orderId:"o",requestKey:"request-001",amount:1000,received:1500};
const row={payment_group_id:"request-001",total_paid:1000,order_status:"completed",duplicate_request:false,cash_received:1500,change_amount:500};
describe("Optical cash tender API",()=>{
 it("accepts authoritative cash and replay result",async()=>{
  for(const duplicate_request of [false,true]){
   const invoke=vi.fn(async()=>({data:[{...row,duplicate_request}],error:null}));
   expect(await executeOpticalCashTenderCandidate({...input,invoke})).toMatchObject({ok:true,received:1500,change:500,data:{duplicate_request}});
   expect(invoke).toHaveBeenCalledTimes(1);
  }
 });
 it("requires explicit stable key and whole LAK tender",async()=>{
  const invoke=vi.fn(async()=>({data:[row],error:null}));
  for(const patch of [{requestKey:undefined},{received:undefined},{received:999},{received:1500.5},{amount:0}])
   expect(await executeOpticalCashTenderCandidate({...input,...patch,invoke})).toMatchObject({ok:false,status:422});
  expect(invoke).not.toHaveBeenCalled();
 });
 it("fails closed on changed or unknown result without retry",async()=>{
  for(const result of [{data:[{...row,change_amount:999}],error:null},{data:null,error:{message:"unknown"}},{data:[],error:null}]){
   const invoke=vi.fn(async()=>result);
   expect(await executeOpticalCashTenderCandidate({...input,invoke})).toMatchObject({ok:false,status:409,diagnostic:expect.any(String)});
   expect(invoke).toHaveBeenCalledTimes(1);
  }
 });
});
