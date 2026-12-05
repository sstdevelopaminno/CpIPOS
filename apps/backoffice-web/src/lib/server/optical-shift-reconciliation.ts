import "server-only";
import {getSupabaseServiceClient} from "@/lib/supabase-admin";
import type {OpticalShiftReconciliation} from "@/lib/optical/shift-reconciliation-types";
export async function readOpticalShiftReconciliation(tenantId:string,branchId:string,shiftId:string):Promise<OpticalShiftReconciliation>{
 const {data,error}=await getSupabaseServiceClient().rpc("optical_shift_reconcile_v1",{p_tenant_id:tenantId,p_branch_id:branchId,p_shift_id:shiftId});
 if(error||!data||typeof data!=="object"||Array.isArray(data))throw Error("optical_shift_reconciliation_unavailable");
 const result=data as unknown as OpticalShiftReconciliation;
 if(result.shift_id!==shiftId||!["LAK","THB"].includes(result.currency)||
 !["opening_cash","order_count","cancelled_count","pending_count","invalid_pos_count","invalid_work_count","pos_sales","pos_cash","pos_transfer","work_cash","work_transfer"].every(k=>typeof (result as unknown as Record<string,unknown>)[k]==="number"&&Number.isFinite((result as unknown as Record<string,number>)[k]))||
 (result.expected_cash!==null&&!Number.isFinite(result.expected_cash)))throw Error("optical_shift_reconciliation_unavailable");
 return result;
}
