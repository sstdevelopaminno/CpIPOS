import {describe,it,expect,vi} from "vitest";
import {beginRwCash,submitRwCash,acknowledgeRwCash,readRwCashJournal,readRwCashGeneration,RW_CASH_RECOVERY_KEY} from "../../src/lib/retail-wholesale/checkout-recovery";
const id=(n:number)=>"00000000-0000-0000-0000-"+String(n).padStart(12,"0"),revision="2026-12-03T06:00:00Z",scope="a".repeat(64),other="b".repeat(64);
const intent={requestId:id(1),priceMode:"wholesale",lines:[{productId:id(2),unit:"carton",quantity:1,revision},{productId:id(3),unit:"piece",quantity:2,revision}],expectedMinor:4150,receivedMinor:4500,policyId:id(4),policyRevision:revision};
const result={requestId:id(1),orderId:id(5),paidMinor:4150,changeMinor:350,duplicate:true};
function store(){const m=new Map<string,string>();return {getItem:(k:string)=>m.get(k)??null,setItem:(k:string,v:string)=>{m.set(k,v);},removeItem:(k:string)=>{m.delete(k);}};}
describe("RW durable cash browser integration",()=>{
 it("release fence rejects both new and recovered payments without dispatch",async()=>{
  const s=store(),post=vi.fn(async()=>result);
  expect(()=>beginRwCash(s,scope,intent,false,null)).toThrow("RW_CHECKOUT_NOT_RELEASED");
  beginRwCash(s,scope,intent,true,null);
  await expect(submitRwCash(s,scope,false,post)).rejects.toThrow("RW_CHECKOUT_NOT_RELEASED");
  expect(post).not.toHaveBeenCalled();expect(readRwCashJournal(s)?.result).toBeNull();
 });
 it("persists exact multi-line intent before dispatch, retains timeout, and reconciles replay after reload",async()=>{
  const s=store();const row=beginRwCash(s,scope,intent,true,null);
  const timeout=vi.fn(async()=>{expect(readRwCashJournal(s)).toEqual(row);throw new Error("timeout");});
  await expect(submitRwCash(s,scope,true,timeout)).rejects.toThrow("timeout");
  expect(readRwCashJournal(s)).toEqual(row);
  expect(()=>beginRwCash(s,scope,{...intent,requestId:id(6)},true,null)).toThrow("RW_CASH_RECOVERY_PENDING");
  const replay=vi.fn(async()=>result);
  await expect(submitRwCash(s,scope,true,replay)).resolves.toEqual(result);
  expect(replay).toHaveBeenCalledTimes(1);expect(replay).toHaveBeenCalledWith(row.intent);
  expect(readRwCashJournal(s)?.result).toEqual(result);
  await expect(submitRwCash(s,scope,true,replay)).resolves.toEqual(result);
  expect(replay).toHaveBeenCalledTimes(1);
  acknowledgeRwCash(s,scope,id(1));expect(readRwCashJournal(s)).toBeNull();
  expect(readRwCashGeneration(s)).toBe(id(1));
  expect(()=>beginRwCash(s,scope,{...intent,requestId:id(6)},true,null)).toThrow("RW_CASH_REQUOTE_REQUIRED");
  expect(beginRwCash(s,scope,{...intent,requestId:id(6)},true,id(1)).intent.requestId).toBe(id(6));
 });
 it("denial, malformed response, changed session and wrong acknowledgement never erase or resend",async()=>{
  const s=store();const row=beginRwCash(s,scope,intent,true,null);
  const post=vi.fn(async()=>({...result,paidMinor:1}));
  await expect(submitRwCash(s,other,true,post)).rejects.toThrow("RW_CASH_RECOVERY_SCOPE_DENIED");
  expect(post).not.toHaveBeenCalled();
  await expect(submitRwCash(s,scope,true,post)).rejects.toThrow("RW_LIVE_RESULT_UNKNOWN");
  await expect(submitRwCash(s,scope,true,async()=>{throw new Error("403");})).rejects.toThrow("403");
  expect(()=>acknowledgeRwCash(s,scope,id(1))).toThrow("RW_CASH_RECOVERY_NOT_CONFIRMED");
  expect(readRwCashJournal(s)).toEqual(row);
 });
 it("unavailable or corrupt storage and insufficient tender fail before dispatch",()=>{
  const s=store();s.setItem(RW_CASH_RECOVERY_KEY,"broken");
  expect(()=>beginRwCash(s,scope,intent,true,null)).toThrow();
  const broken={...store(),setItem:()=>{}};
  expect(()=>beginRwCash(broken,scope,intent,true,null)).toThrow("RW_CASH_RECOVERY_STORAGE_FAILED");
  expect(()=>beginRwCash(store(),scope,{...intent,receivedMinor:4149},true,null)).toThrow();
 });
});
