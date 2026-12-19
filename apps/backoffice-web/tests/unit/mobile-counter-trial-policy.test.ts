import {describe,expect,it} from "vitest";
import {mobileCounterContractAllowed,mobileCounterTrialAllowed} from "@/lib/mobile-counter-trial-policy";
const now=Date.parse("2026-12-19T00:00:00Z"), end="2026-12-31T00:00:00Z", branch="branch-a";
const contract={status:"trial",ended_at:end,amount_per_cycle:0,metadata:{mobile_counter_pilot:{enabled:true,branch_ids:[branch],trial_sales_enabled:true}}};
const life={lifecycle_status:"trial",data_home:"primary",desired_data_home:"primary",migration_status:"idle",access_locked:false,lock_reason:null,trial_expires_at:end,payment_review_status:"none"};
const runtime={lifecycle_status:"trial",access_locked:false,lock_reason:null,expires_at:end};
describe("dedicated mobile trial admission (not checkout release)",()=>{
 it("admits only the matching explicitly approved branch and current synced trial",()=>{
  expect(mobileCounterTrialAllowed(contract,branch,life,runtime,now)).toBe(true);
  expect(mobileCounterTrialAllowed(contract,"other-branch",life,runtime,now)).toBe(false);
 });
 it("keeps the existing paid opt-in path independent",()=>{
  expect(mobileCounterContractAllowed({...contract,status:"active",metadata:{mobile_counter_pilot:{enabled:true,branch_ids:[branch]}}},branch,now)).toBe(true);
 });
 it("denies trial without separate explicit grant, or when any end date is invalid",()=>{
  expect(mobileCounterContractAllowed({...contract,metadata:{mobile_counter_pilot:{enabled:true,branch_ids:[branch]}}},branch,now)).toBe(false);
  for(const ended_at of [null,"invalid","2026-12-18T00:00:00Z",new Date(now).toISOString()]) {
   expect(mobileCounterTrialAllowed({...contract,ended_at},branch,life,runtime,now)).toBe(false);
  }
 });
 it("denies stale expired lifecycle/runtime, locks, old data planes and review states",()=>{
  for(const patch of [{lifecycle_status:"expired"},{data_home:"trial"},{desired_data_home:"trial"},{migration_status:"running"},{access_locked:true},{lock_reason:"blocked"},{payment_review_status:"under_review"},{trial_expires_at:"2026-12-30T00:00:00Z"}]) {
   expect(mobileCounterTrialAllowed(contract,branch,{...life,...patch},runtime,now)).toBe(false);
  }
  for(const patch of [{lifecycle_status:"expired"},{access_locked:true},{lock_reason:"blocked"},{expires_at:"2026-12-30T00:00:00Z"}]) {
   expect(mobileCounterTrialAllowed(contract,branch,life,{...runtime,...patch},now)).toBe(false);
  }
 });
 it("refuses payment assumptions, missing state and exact expiration",()=>{
  expect(mobileCounterTrialAllowed({...contract,amount_per_cycle:5000},branch,life,runtime,now)).toBe(false);
  expect(mobileCounterTrialAllowed(contract,branch,null,runtime,now)).toBe(false);
  expect(mobileCounterTrialAllowed(contract,branch,life,null,now)).toBe(false);
  expect(mobileCounterTrialAllowed(contract,branch,life,runtime,Date.parse(end))).toBe(false);
 });
});
