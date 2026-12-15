/** Browser-tab recovery only. The server remains the payment authority. */
type Attempt = {orderId:string;paymentId:string;digest:string};
type Reservation = Attempt & {retry:boolean};
const uuid=/^[0-9a-f]{8}(?:-[0-9a-f]{4}){3}-[0-9a-f]{12}$/i;
function key(scope:string){return "cpipos:optical-deposit-pending:"+scope;}
export async function reserveOpticalDepositAttempt(scope:string,signature:string):Promise<Reservation>{
 if(!scope)throw Error("OPTICAL_DEPOSIT_PENDING_RECONCILIATION");
 const digest=Array.from(new Uint8Array(await crypto.subtle.digest("SHA-256",new TextEncoder().encode(signature))),b=>b.toString(16).padStart(2,"0")).join("");
 const raw=sessionStorage.getItem(key(scope));
 if(raw!==null){
  const saved=JSON.parse(raw) as Attempt;
  if(!saved||!uuid.test(saved.orderId)||!uuid.test(saved.paymentId)||saved.orderId===saved.paymentId||saved.digest!==digest)
   throw Error("OPTICAL_DEPOSIT_PENDING_RECONCILIATION");
  return {...saved,retry:true};
 }
 const saved:Attempt={orderId:crypto.randomUUID(),paymentId:crypto.randomUUID(),digest};
 sessionStorage.setItem(key(scope),JSON.stringify(saved));
 return {...saved,retry:false};
}
export function completeOpticalDepositAttempt(scope:string,attempt:Attempt){
 const raw=sessionStorage.getItem(key(scope));
 if(raw===null)throw Error("OPTICAL_DEPOSIT_PENDING_RECONCILIATION");
 const saved=JSON.parse(raw) as Attempt;
 if(!saved||saved.orderId!==attempt.orderId||saved.paymentId!==attempt.paymentId||saved.digest!==attempt.digest)
  throw Error("OPTICAL_DEPOSIT_PENDING_RECONCILIATION");
 sessionStorage.removeItem(key(scope));
}
/** Only the first HTTP attempt can be released on a definite pre-RPC rejection.
 * A rejection of a retry tells us nothing about the earlier unknown transaction.
 */
export function releaseRejectedOpticalDepositAttempt(scope:string,attempt:Reservation,response:Pick<Response,"ok"|"headers">):boolean{
 if(attempt.retry||response.ok||response.headers.get("X-Optical-Transaction-State")!=="not-started")return false;
 completeOpticalDepositAttempt(scope,attempt);
 return true;
}
