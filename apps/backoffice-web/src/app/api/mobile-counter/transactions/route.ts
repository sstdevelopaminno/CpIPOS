import {NextResponse} from "next/server";
import {requireMobileCounterPilot} from "@/lib/server/mobile-counter-pilot-guard";
import {PosGuardError,requirePermission,updateCachedPosSessionShift} from "@/lib/pos-session-guard";
import {FeatureGateError} from "@/lib/feature-gate";
import {getPrimarySupabaseServiceClient} from "@/lib/supabase-admin";
import {dispatchMobileTransaction,MobileTransactionError,mobileCounterWriteReleaseAllowed,parseMobileTransaction} from "@/lib/retail-wholesale/mobile-transaction-contract";

export const dynamic="force-dynamic";
function reply(data:unknown,status=200){return NextResponse.json(data,{status,headers:{"Cache-Control":"private, no-store"}});}
export async function POST(request:Request){
 try{
  const origin=process.env.MOBILE_COUNTER_LOGIN_ORIGIN?.trim();
  if(!mobileCounterWriteReleaseAllowed()||process.env.MOBILE_COUNTER_ONLY_DEPLOYMENT!=="true"||
     process.env.MOBILE_COUNTER_CHECKOUT_ENABLED!=="true"||process.env.MOBILE_COUNTER_EMPTY_SHIFT_CLOSE_ENABLED==="true"||
     !origin||new URL(request.url).origin!==origin||request.headers.get("origin")!==origin)
   return reply({error:{code:"mobile_transaction_not_released"}},403);
  const {scope,shift}=await requireMobileCounterPilot();
  const s=scope.session;
  requirePermission(scope,"sale:create");
  // Bind stale tabs to the current server-verified shift; never accept scope IDs in JSON.
  if(request.headers.get("x-mobile-shift")!==shift.id||!s.device_id) return reply({error:{code:"mobile_transaction_scope_changed"}},409);
  const raw:unknown=await request.json().catch(()=>null);
  let action:ReturnType<typeof parseMobileTransaction>["action"];
  try{action=parseMobileTransaction(raw).action;}catch{return reply({error:{code:"mobile_transaction_invalid"}},422);}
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
