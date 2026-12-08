import {describe,it,expect} from "vitest";
import {rwReceiptProgress,rwNoticeProgress,readRwDocumentResult,rememberRwDocumentResult,type RwDocumentResult} from "../../src/lib/printing/rw-checkout-print-progress";
const attempt={orderNo:"TKO-1",startedAt:100};
const event=(jobId:string,receipt:boolean,status:"spooled"|"failed"="spooled",orderNo="TKO-1",receivedAt=101):RwDocumentResult=>({jobId,receipt,status,orderNo,receivedAt});
describe("RW Windows checkout print progress",()=>{
 it("does not close receipt for notice, stale, foreign or queued-only results",()=>{
  expect(rwReceiptProgress(attempt,[event("notice",false),event("stale",true,"spooled","TKO-1",99),event("other",true,"spooled","TKO-2")],false)).toBe("pending");
  expect(rwReceiptProgress(attempt,[],true)).toBe("unknown");
  expect(rwReceiptProgress(attempt,[event("sale",true)],false)).toBe("spooled");
  expect(rwReceiptProgress(attempt,[event("sale",true,"failed")],false)).toBe("failed");
 });
 it("requires every exact notice job ID and ignores receipt results",()=>{
  const notice={...attempt,jobIds:["a","b"]};
  expect(rwNoticeProgress(notice,[event("a",false),event("b",true)],false)).toBe("pending");
  expect(rwNoticeProgress(notice,[event("a",false),event("b",false)],false)).toBe("spooled");
  expect(rwNoticeProgress(notice,[event("a",false,"failed")],false)).toBe("failed");
  expect(rwNoticeProgress({...attempt,jobIds:[]},[],true)).toBe("unknown");
 });
 it("bounds and validates local events",()=>{
  expect(readRwDocumentResult({jobId:"",receipt:true,status:"spooled",orderNo:null},101)).toBeNull();
  expect(readRwDocumentResult({jobId:"a",receipt:false,status:"queued",orderNo:null},101)).toBeNull();
  expect(rememberRwDocumentResult(Array.from({length:64},(_,i)=>event(String(i),false)),event("last",false))).toHaveLength(64);
 });
});
