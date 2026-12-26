import {parseRwLiveCashIntent,parseRwCashRpcResult} from "./live-cash-contract";
import {parseRwAtomicStatus,parseRwAckInput,parseRwAcknowledgement,type RwAtomicPaid} from "./live-reconciliation";
import {rwUuid} from "./canonical-boundary";

export type MobileCashIntent=ReturnType<typeof parseRwLiveCashIntent>;
export type MobileCashDraft=Omit<MobileCashIntent,"requestId"|"receivedMinor">;
export type MobileJournal=
 | {version:1;shiftId:string;kind:"cash";requestId:string;intent:MobileCashIntent|null}
 | {version:1;shiftId:string;kind:"close";actualMinor:number};
export const MOBILE_JOURNAL_KEY="cpipos-mobile-counter:transaction:v1";
const MAX=999999999999;
function amount(x:unknown){if(typeof x!=="number"||!Number.isSafeInteger(x)||x<0||x>MAX)throw new Error("invalid amount");return x;}
export function mobileMoneyMinor(raw:string){
 if(!/^\d{1,10}(?:\.\d{1,2})?$/.test(raw))throw new Error("กรุณากรอกจำนวนเงินที่ถูกต้อง");
 const [whole,frac=""]=raw.split(".");
 return amount(Number(whole)*100+Number(frac.padEnd(2,"0")));
}
export function parseMobileJournal(raw:string|null):MobileJournal|null{
 if(raw===null)return null;
 const x=JSON.parse(raw);
 if(!x||typeof x!=="object"||Array.isArray(x)||x.version!==1)throw new Error("invalid journal");
 const shiftId=rwUuid(x.shiftId);
 if(x.kind==="cash"&&Object.keys(x).length===5){
  const requestId=rwUuid(x.requestId);
  const intent=x.intent===null?null:parseRwLiveCashIntent(x.intent);
  if(intent&&intent.requestId!==requestId)throw new Error("journal request mismatch");
  return {version:1,shiftId,kind:"cash",requestId,intent};
 }
 if(x.kind==="close"&&Object.keys(x).length===4)return {version:1,shiftId,kind:"close",actualMinor:amount(x.actualMinor)};
 throw new Error("invalid journal");
}
type StorageLike=Pick<Storage,"getItem"|"setItem"|"removeItem">;
export function readMobileJournal(store:StorageLike){return parseMobileJournal(store.getItem(MOBILE_JOURNAL_KEY));}
export function writeMobileJournal(store:StorageLike,j:MobileJournal){
 const encoded=JSON.stringify(j);
 parseMobileJournal(encoded);
 if(store.getItem(MOBILE_JOURNAL_KEY)!==null)throw new Error("existing journal cannot be overwritten");
 store.setItem(MOBILE_JOURNAL_KEY,encoded);
 if(store.getItem(MOBILE_JOURNAL_KEY)!==encoded)throw new Error("journal not durable");
}
export function assertMatchingJournal(store:StorageLike,j:MobileJournal){
 const current=readMobileJournal(store);
 if(!current||JSON.stringify(current)!==JSON.stringify(j))throw new Error("journal changed");
}
export function clearMobileJournal(store:StorageLike,j:MobileJournal){
 assertMatchingJournal(store,j);
 store.removeItem(MOBILE_JOURNAL_KEY);
 if(store.getItem(MOBILE_JOURNAL_KEY)!==null)throw new Error("journal not cleared");
}
export function assertMobileJournalScope(j:MobileJournal,shiftId:string){
 if(j.shiftId!==rwUuid(shiftId))throw new Error("พบรายการค้างจากกะอื่น กรุณาให้ผู้ดูแลตรวจสอบ");
}
export function parseMobilePaidStatus(raw:unknown,j:Extract<MobileJournal,{kind:"cash"}>){
 const status=parseRwAtomicStatus(raw,j.requestId);
 if((status.status==="snapshot_paid"||status.status==="acknowledged_paid")&&j.intent&&
    (status.paidMinor!==j.intent.expectedMinor||status.receivedMinor!==j.intent.receivedMinor||status.changeMinor!==j.intent.receivedMinor-j.intent.expectedMinor))throw new Error("paid evidence mismatch");
 return status;
}
export function mobileCheckoutEvidence(raw:unknown,j:Extract<MobileJournal,{kind:"cash"}>){
 if(!j.intent)throw new Error("original intent unavailable");
 return parseRwCashRpcResult(raw,j.intent);
}
export function mobileAckData(paid:RwAtomicPaid){
 return parseRwAckInput({requestId:paid.requestId,orderId:paid.orderId,paidMinor:paid.paidMinor,receivedMinor:paid.receivedMinor,changeMinor:paid.changeMinor});
}
export function verifyMobileAck(raw:unknown,paid:RwAtomicPaid){return parseRwAcknowledgement(raw,mobileAckData(paid));}
export function verifyMobileClose(raw:unknown,j:Extract<MobileJournal,{kind:"close"}>){
 if(!raw||typeof raw!=="object"||Array.isArray(raw))throw new Error("close receipt missing");
 const x=raw as Record<string,unknown>;
 if(x.closed!==true||x.shiftId!==j.shiftId||x.actualMinor!==j.actualMinor||x.expectedMinor!==j.actualMinor||
    amount(x.openingMinor)+amount(x.cashSalesMinor)!==j.actualMinor||typeof x.closedAt!=="string"||!Number.isFinite(Date.parse(x.closedAt)))throw new Error("close receipt mismatch");
 return {closed:true,actualMinor:j.actualMinor,closedAt:x.closedAt};
}

/** Unknown is not proof of rollback; only the exact recovered server receipt can
 * clear the persisted close marker. This operation never dispatches close. */
export async function recoverMobileClose(store:StorageLike,j:Extract<MobileJournal,{kind:"close"}>,lookup:()=>Promise<unknown>){
 assertMatchingJournal(store,j);
 const raw=await lookup();
 if(!raw||typeof raw!=="object"||Array.isArray(raw))throw new Error("ไม่พบหลักฐานปิดกะ");
 const r=raw as Record<string,unknown>;
 if(r.shiftId!==j.shiftId||r.readOnly!==true)throw new Error("หลักฐานปิดกะไม่ตรงกับกะเดิม");
 if(r.status==="unknown")return null;
 if(r.status!=="closed")throw new Error("ไม่สามารถยืนยันหลักฐานปิดกะ");
 const receipt=verifyMobileClose(raw,j);
 clearMobileJournal(store,j);
 return receipt;
}
