/** Pure, fail-closed eligibility for the dedicated Mobile Counter only.
 * Existing paid plans keep their existing path. A trial needs a separate
 * explicit branch grant and current, matching Primary lifecycle/runtime.
 * This is admission only; it does not release any financial RPC.
 */
type Contract = {status:string;ended_at:string|null;amount_per_cycle?:unknown;metadata?:unknown};
type Lifecycle = {lifecycle_status:string;data_home:string;desired_data_home:string;migration_status:string;access_locked:boolean;lock_reason:string|null;trial_expires_at:string|null;payment_review_status:string|null};
type Runtime = {lifecycle_status:string;access_locked:boolean;lock_reason:string|null;expires_at:string|null};
function record(value:unknown):Record<string,unknown>|null {
  return value!==null&&typeof value==="object"&&!Array.isArray(value)?value as Record<string,unknown>:null;
}
function future(value:unknown,now:number):boolean {
  return typeof value==="string"&&Number.isFinite(Date.parse(value))&&Date.parse(value)>now;
}
export function mobileCounterContractAllowed(contract:Contract|null,branch:string,now:number):boolean {
  if(!contract||!Number.isFinite(now)||!["active","trial"].includes(contract.status)) return false;
  if(contract.ended_at!==null&&!future(contract.ended_at,now)) return false;
  const grant=record(record(contract.metadata)?.mobile_counter_pilot);
  if(grant?.enabled!==true||!Array.isArray(grant.branch_ids)||!grant.branch_ids.includes(branch)) return false;
  return contract.status==="active" || (grant.trial_sales_enabled===true&&future(contract.ended_at,now));
}
export function mobileCounterTrialAllowed(contract:Contract|null,branch:string,life:Lifecycle|null,runtime:Runtime|null,now:number):boolean {
  if(contract?.status!=="trial"||!mobileCounterContractAllowed(contract,branch,now)||!life||!runtime) return false;
  if(contract.amount_per_cycle!==0) return false;
  if(life.lifecycle_status!=="trial"||life.data_home!=="primary"||life.desired_data_home!=="primary"||
     !["idle","complete"].includes(life.migration_status)||life.access_locked!==false||life.lock_reason!==null||
     life.payment_review_status!=="none"||!future(life.trial_expires_at,now)) return false;
  if(runtime.lifecycle_status!=="trial"||runtime.access_locked!==false||runtime.lock_reason!==null||!future(runtime.expires_at,now)) return false;
  return Date.parse(life.trial_expires_at!)===Date.parse(contract.ended_at!)&&Date.parse(runtime.expires_at!)===Date.parse(life.trial_expires_at!);
}
