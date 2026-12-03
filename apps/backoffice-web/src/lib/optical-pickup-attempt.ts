/** Tab-scoped recovery; only the server can confirm a financial transaction. */
export type PickupAttempt = {key:string;amount:number;total:number};
const uuid=/^[0-9a-f]{8}(?:-[0-9a-f]{4}){3}-[0-9a-f]{12}$/i;
const storageKey=(orderId:string)=>"cpipos:optical-pickup:"+orderId;
function validate(orderId:string,amount:number,total:number){
 if(!uuid.test(orderId)||!Number.isSafeInteger(amount)||!Number.isSafeInteger(total)||amount<=0||amount>total)
  throw Error("OPTICAL_PICKUP_RECONCILIATION_REQUIRED");
}
export function readPickupAttempt(orderId:string,amount:number,total:number):PickupAttempt|null{
 validate(orderId,amount,total);
 const raw=sessionStorage.getItem(storageKey(orderId));
 if(raw===null)return null;
 const saved=JSON.parse(raw) as PickupAttempt;
 if(!saved||typeof saved.key!=="string"||!uuid.test(saved.key)||saved.amount!==amount||saved.total!==total)
  throw Error("OPTICAL_PICKUP_RECONCILIATION_REQUIRED");
 return saved;
}
export function reservePickupAttempt(orderId:string,amount:number,total:number):PickupAttempt{
 if(readPickupAttempt(orderId,amount,total)!==null)throw Error("OPTICAL_PICKUP_RECONCILIATION_REQUIRED");
 const saved={key:crypto.randomUUID(),amount,total};
 sessionStorage.setItem(storageKey(orderId),JSON.stringify(saved));
 return saved;
}
/** A later rejection cannot prove an earlier ambiguous request did not commit. */
export function releaseRejectedPickupAttempt(orderId:string,attempt:PickupAttempt,retry:boolean,response:Pick<Response,"ok"|"headers">):boolean{
 if(retry||response.ok||response.headers.get("X-Optical-Transaction-State")!=="not-started")return false;
 const saved=readPickupAttempt(orderId,attempt.amount,attempt.total);
 if(!saved||saved.key!==attempt.key)throw Error("OPTICAL_PICKUP_RECONCILIATION_REQUIRED");
 sessionStorage.removeItem(storageKey(orderId));
 return true;
}
