// A successful authenticated claim can consume a prior checkout wake once.
// Keep the original absolute deadline; no extension by repeated empty claims.
export function checkoutWakeBurstDeadline(input:{now:number;pendingUntil:number;enrolled:boolean;visible:boolean}):number{
 if(!input.enrolled||!input.visible||input.pendingUntil<=input.now)return 0;
 return Math.min(input.pendingUntil,input.now+5000);
}
