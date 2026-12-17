import {NextResponse} from "next/server";
import {requireMobileCounterPilot,requireMobileCounterSession} from "@/lib/server/mobile-counter-pilot-guard";
import {PosGuardError,requirePermission,updateCachedPosSessionShift} from "@/lib/pos-session-guard";
import {FeatureGateError} from "@/lib/feature-gate";
import {getPrimarySupabaseServiceClient} from "@/lib/supabase-admin";
import {rwUuid} from "@/lib/retail-wholesale/canonical-boundary";
import {dispatchMobileTransaction,MobileTransactionError,mobileCounterTransactionEnabled,parseMobileTransaction} from "@/lib/retail-wholesale/mobile-transaction-contract";

export const dynamic="force-dynamic";
function reply(data:unknown,status=200){return NextResponse.json(data,{status,headers:{"Cache-Control":"private, no-store"}});}
export async function POST(request:Request){
 try{
  const origin=process.env.MOBILE_COUNTER_LOGIN_ORIGIN?.trim();
  if(!mobileCounterTransactionEnabled(process.env)||
     !origin||new URL(request.url).origin!==origin||request.headers.get("origin")!==origin)
   return reply({error:{code:"mobile_transaction_not_released"}},403);
  const raw:unknown=await request.json().catch(()=>null);
  let action:ReturnType<typeof parseMobileTransaction>["action"],requestedShift:string;
  try{action=parseMobileTransaction(raw).action;requestedShift=rwUuid(request.headers.get("x-mobile-shift"));}catch{return reply({error:{code:"mobile_transaction_invalid"}},422);}
  // Historical lookup is read-only and still authenticated against the same
  // session/device; SQL matches the original receipt and closed shift.
  if(action==="close_status"){
   const {scope,shiftId}=await requireMobileCounterSession();
   const s=scope.session;
   requirePermission(scope,"sale:create");requirePermission(scope,"shift:close");
   if(!s.device_id||(shiftId!==null&&shiftId!==requestedShift))return reply({error:{code:"mobile_transaction_scope_changed"}},409);
   const db=getPrimarySupabaseServiceClient();
   const data=await dispatchMobileTransaction({...s,shift_id:requestedShift,device_id:s.device_id},raw,
    async(name,args)=>await db.rpc(name,args).abortSignal(AbortSignal.timeout(15000)));
   return reply({data});
  }
  const {scope,shift}=await requireMobileCounterPilot();
  const s=scope.session;
  requirePermission(scope,"sale:create");
  if(requestedShift!==shift.id||!s.device_id)return reply({error:{code:"mobile_transaction_scope_changed"}},409);
  if(action==="close")requirePermission(scope,"shift:close");
  const db=getPrimarySupabaseServiceClient();
  const data=await dispatchMobileTransaction({...s,shift_id:shift.id,device_id:s.device_id},raw,
   async(name,args)=>await db.rpc(name,args).abortSignal(AbortSignal.timeout(15000)));
  if(action==="close")updateCachedPosSessionShift(s.id,null);
  return reply({data});
 }catch(e){
  if(e instanceof PosGuardError||e instanceof FeatureGateError||e instanceof MobileTransactionError)return reply({error:{code:e.code}},e.status);
  return reply({error:{code:"mobile_transaction_result_unknown"}},503);
 }
}
