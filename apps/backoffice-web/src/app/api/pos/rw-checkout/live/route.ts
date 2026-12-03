import {requirePosSession,PosGuardError} from "@/lib/pos-session-guard";
import {ok,fail} from "@/lib/http";
import {authorizeLiveRwCheckoutRead,liveRwCheckoutEnabled,LiveRwCheckoutError,readLiveRwSku,readLiveRwTax,readLiveRwQuote,writeLiveRwCash,assertRwLiveScopeBinding,readLiveRwReconciliation,listLiveRwRecent,readLiveRwAtomic,listLiveRwPending,acknowledgeLiveRwPaid} from "@/lib/server/rw-live-checkout";
import {rwExclusiveCashAllowed,rwAtomicRecoveryReleaseAllowed} from "@/lib/retail-wholesale/live-reconciliation";
import {rwCashWriteReleaseAllowed} from "@/lib/retail-wholesale/live-cash-contract";
export const dynamic="force-dynamic";
function nc(r:Response){r.headers.set("Cache-Control","private, no-store, max-age=0");return r;}
function denied(code:string,status:number){return nc(fail(code,code,status));}
function error(e:unknown){if(e instanceof LiveRwCheckoutError)return denied(e.code,e.status);if(e instanceof PosGuardError)return denied("RW_LIVE_SCOPE_DENIED",e.status);return denied("RW_LIVE_READ_UNAVAILABLE",503);}
export async function GET(req:Request){
 if(!liveRwCheckoutEnabled())return denied("RW_LIVE_READ_DISABLED",503);
 if(req.headers.get("sec-fetch-site")==="cross-site")return denied("ORIGIN_FORBIDDEN",403);
 try{
  const c=await authorizeLiveRwCheckoutRead(await requirePosSession());
  assertRwLiveScopeBinding(c,req.headers.get("x-rw-scope"));
  const q=new URL(req.url).searchParams;
  if(q.get("view")==="context"&&Array.from(q.keys()).length===1)return nc(ok({readOnly:true,checkoutEnabled:false,writerInstalled:false,tax:await readLiveRwTax(c)}));
  if(q.get("view")==="pending"&&Array.from(q.keys()).length===1){assertRwLiveScopeBinding(c,req.headers.get("x-rw-scope"),true);return nc(ok(await listLiveRwPending(c)));}
  if(q.get("view")==="recent"&&Array.from(q.keys()).length===1){assertRwLiveScopeBinding(c,req.headers.get("x-rw-scope"),true);return nc(ok(await listLiveRwRecent(c)));}
  if(q.get("view")==="product"&&Array.from(q.keys()).length===2&&q.has("sku"))return nc(ok(await readLiveRwSku(c,q.get("sku")??"")));
  return denied("RW_LIVE_INVALID_INPUT",422);
 }catch(e){return error(e);}
}
export async function POST(req:Request){
 if(!liveRwCheckoutEnabled())return denied("RW_LIVE_READ_DISABLED",503);
 if(req.headers.get("origin")!==new URL(req.url).origin||req.headers.get("content-type")?.split(";")[0].trim().toLowerCase()!=="application/json")return denied("ORIGIN_FORBIDDEN",403);
 const q=new URL(req.url).searchParams,view=q.get("view");
 if(Array.from(q.keys()).length!==1||(view!=="quote"&&view!=="cash"&&view!=="reconcile"&&view!=="atomic"&&view!=="ack"))return denied("RW_CHECKOUT_NOT_RELEASED",503);
 if((view==="atomic"||view==="ack"||view==="cash")&&!rwAtomicRecoveryReleaseAllowed())return denied("RW_ATOMIC_NOT_RELEASED",503);
 if(view==="cash"&&(!rwCashWriteReleaseAllowed()||!rwExclusiveCashAllowed()))return denied("RW_CHECKOUT_NOT_RELEASED",503);
 try{
  const c=await authorizeLiveRwCheckoutRead(await requirePosSession());
  assertRwLiveScopeBinding(c,req.headers.get("x-rw-scope"),view!=="quote");
  const size=Number(req.headers.get("content-length")??0);
  if(!Number.isFinite(size)||size<0||size>65536)return denied("RW_LIVE_INVALID_INPUT",422);
  const reader=req.body?.getReader();if(!reader)return denied("RW_LIVE_INVALID_INPUT",422);
  let raw="",total=0,input:unknown;const decoder=new TextDecoder("utf-8",{fatal:true});
  try{for(;;){const {done,value}=await reader.read();if(done)break;total+=value.byteLength;if(total>65536){await reader.cancel();return denied("RW_LIVE_INVALID_INPUT",422);}raw+=decoder.decode(value,{stream:true});}raw+=decoder.decode();input=JSON.parse(raw);}catch{return denied("RW_LIVE_INVALID_INPUT",422);}finally{reader.releaseLock();}
  return nc(ok(view==='cash'?await writeLiveRwCash(c,input):view==='reconcile'?await readLiveRwReconciliation(c,input):view==='atomic'?await readLiveRwAtomic(c,input):view==='ack'?await acknowledgeLiveRwPaid(c,input):await readLiveRwQuote(c,input)));
 }catch(e){return error(e);}
}
