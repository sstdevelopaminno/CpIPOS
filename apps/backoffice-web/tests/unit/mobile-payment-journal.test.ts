import {describe,expect,it} from "vitest";
import {parseRwLiveCashIntent} from "../../src/lib/retail-wholesale/live-cash-contract";
import {mobileCounterTransactionEnabled} from "../../src/lib/retail-wholesale/mobile-transaction-contract";
import {MOBILE_JOURNAL_KEY,type MobileJournal,mobileMoneyMinor,parseMobileJournal,readMobileJournal,writeMobileJournal,clearMobileJournal,assertMobileJournalScope,parseMobilePaidStatus,mobileCheckoutEvidence,mobileAckData,verifyMobileAck,verifyMobileClose,recoverMobileClose} from "../../src/lib/retail-wholesale/mobile-payment-journal";

const id=(n:number)=>"00000000-0000-0000-0000-"+String(n).padStart(12,"0");
const revision="2026-12-03T06:00:00Z",shiftId=id(1),requestId=id(2),orderId=id(3);
const intent=parseRwLiveCashIntent({requestId,priceMode:"wholesale",lines:[{productId:id(4),unit:"piece",quantity:2,revision}],expectedMinor:1840,receivedMinor:2000,policyId:id(5),policyRevision:revision});
const journal:Extract<MobileJournal,{kind:"cash"}>={version:1,shiftId,kind:"cash",requestId,intent};
const paid={status:"snapshot_paid" as const,requestId,orderId,paidMinor:1840,receivedMinor:2000,changeMinor:160};
function storage(){
 const items=new Map<string,string>();
 return {getItem:(k:string)=>items.get(k)??null,setItem:(k:string,v:string)=>{items.set(k,v)},removeItem:(k:string)=>{items.delete(k)}};
}
describe("mobile client cash journal",()=>{
 it("configuration cannot activate financial transactions",()=>expect(mobileCounterTransactionEnabled({
  MOBILE_COUNTER_ONLY_DEPLOYMENT:"true",MOBILE_COUNTER_CHECKOUT_ENABLED:"true",MOBILE_COUNTER_SHIFT_ENABLED:"true",MOBILE_COUNTER_RW_QUOTE_ENABLED:"true",MOBILE_COUNTER_EMPTY_SHIFT_CLOSE_ENABLED:"false"
 })).toBe(false));
 it("parses exact satang values rather than floating arithmetic",()=>{
  expect(mobileMoneyMinor("18.40")).toBe(1840);
  expect(mobileMoneyMinor("0.01")).toBe(1);
  expect(mobileMoneyMinor("0")).toBe(0);
  expect(mobileMoneyMinor("9999999999.99")).toBe(999999999999);
  for(const invalid of ["","-1","1e2","1.001","1,000","10000000000"," NaN "])expect(()=>mobileMoneyMinor(invalid)).toThrow();
 });
 it("reload preserves immutable request ID, lines, exact cash and policy",()=>{
  const store=storage();writeMobileJournal(store,journal);
  expect(readMobileJournal(store)).toEqual(journal);
  expect(()=>writeMobileJournal(store,{...journal,requestId:id(9),intent:null})).toThrow();
  expect(readMobileJournal(store)).toEqual(journal);
 });
 it("fails closed when storage is unavailable or silently drops writes",()=>{
  expect(()=>writeMobileJournal({getItem:()=>null,setItem:()=>{throw new Error("quota")},removeItem:()=>{}},journal)).toThrow();
  expect(()=>writeMobileJournal({getItem:()=>null,setItem:()=>{},removeItem:()=>{}},journal)).toThrow();
 });
 it("rejects corrupt storage and stale shift or changed identity",()=>{
  expect(()=>parseMobileJournal("{")).toThrow();
  expect(()=>parseMobileJournal(JSON.stringify({...journal,requestId:id(99)}))).toThrow();
  expect(()=>assertMobileJournalScope(journal,id(99))).toThrow();
  const store=storage();writeMobileJournal(store,journal);
  expect(()=>clearMobileJournal(store,{...journal,requestId:id(99),intent:null})).toThrow();
  expect(store.getItem(MOBILE_JOURNAL_KEY)).not.toBeNull();
 });
 it("status unknown is recoverable but not payment evidence",()=>{
  expect(parseMobilePaidStatus({status:"registered_unknown",requestId},journal)).toEqual({status:"registered_unknown",requestId});
  expect(()=>parseMobilePaidStatus({...paid,receivedMinor:2001,changeMinor:161},journal)).toThrow();
  expect(()=>mobileCheckoutEvidence({...paid,duplicate:false},{...journal,intent:null})).toThrow();
 });
 it("paid, change and ACK must agree exactly before clearing",()=>{
  const store=storage();writeMobileJournal(store,journal);
  expect(mobileCheckoutEvidence({...paid,duplicate:false},journal)).toMatchObject({orderId,paidMinor:1840,changeMinor:160});
  expect(parseMobilePaidStatus(paid,journal)).toEqual(paid);
  const ack={...paid,status:"acknowledged_paid",resolvedAt:revision,duplicate:false};
  expect(mobileAckData(paid)).toEqual({requestId,orderId,paidMinor:1840,receivedMinor:2000,changeMinor:160});
  expect(()=>verifyMobileAck({...ack,orderId:id(99)},paid)).toThrow();
  expect(readMobileJournal(store)).toEqual(journal);
  expect(verifyMobileAck(ack,paid)).toMatchObject({status:"acknowledged_paid"});
  clearMobileJournal(store,journal);expect(readMobileJournal(store)).toBeNull();
 });
 it("persisted close marker survives unknown response; receipt must match exact shift and cash",()=>{
  const j:Extract<MobileJournal,{kind:"close"}>={version:1,shiftId,kind:"close",actualMinor:11840};
  const store=storage();writeMobileJournal(store,j);
  const receipt={closed:true,shiftId,actualMinor:11840,expectedMinor:11840,openingMinor:10000,cashSalesMinor:1840,closedAt:revision};
  expect(()=>verifyMobileClose({...receipt,shiftId:id(99)},j)).toThrow();
  expect(()=>verifyMobileClose({...receipt,expectedMinor:11839},j)).toThrow();
  expect(readMobileJournal(store)).toEqual(j);
  expect(verifyMobileClose(receipt,j)).toMatchObject({closed:true,actualMinor:11840});
  clearMobileJournal(store,j);expect(readMobileJournal(store)).toBeNull();
 });
 it("only exact read-only server recovery clears a lost close marker",async()=>{
  const j:Extract<MobileJournal,{kind:"close"}>={version:1,shiftId,kind:"close",actualMinor:11840};
  const store=storage();writeMobileJournal(store,j);
  const receipt={status:"closed",readOnly:true,closed:true,shiftId,actualMinor:11840,expectedMinor:11840,openingMinor:10000,cashSalesMinor:1840,closedAt:revision};
  expect(await recoverMobileClose(store,j,async()=>({status:"unknown",readOnly:true,shiftId}))).toBeNull();
  await expect(recoverMobileClose(store,j,async()=>({...receipt,actualMinor:11839}))).rejects.toThrow();
  await expect(recoverMobileClose(store,j,async()=>({...receipt,readOnly:false}))).rejects.toThrow();
  await expect(recoverMobileClose(store,j,async()=>({...receipt,shiftId:id(99)}))).rejects.toThrow();
  expect(readMobileJournal(store)).toEqual(j);
  expect(await recoverMobileClose(store,j,async()=>receipt)).toMatchObject({closed:true,actualMinor:11840});
  expect(readMobileJournal(store)).toBeNull();
 });

});
