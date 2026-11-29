import {describe,it,expect} from "vitest";
import {parseLiveTransferExecution,rwTransferExecutionRoleAllowed} from "../../src/lib/retail-wholesale/live-transfer-execution";
const transferId="00000000-0000-0000-0000-000000000001",requestId="00000000-0000-0000-0000-000000000002";
const base={transferId,requestId};
describe("RW live transfer execution boundary",()=>{
 it("accepts exact commands and retains retry IDs",()=>{
  for(const action of ["approve","dispatch"]){const c={...base,action};expect(parseLiveTransferExecution(c)).toEqual(c);}
  const c={...base,action:"receive_line",sku:"A",quantity:2};expect(parseLiveTransferExecution(c)).toEqual(c);
 });
 it("rejects caller scope, unknown actions, and arbitrary costs",()=>{
  for(const v of [null,[],{...base,action:"approve",tenantId:transferId},{...base,action:"dispatch",branchId:transferId},{...base,action:"approve",actorId:transferId},{...base,action:"cancel"},{...base,action:"dispatch",requestId:"bad"},{...base,action:"receive_line",sku:"A",quantity:1,unitCost:0},{...base,action:"receive_line",sku:" A",quantity:1},{...base,action:"receive_line",sku:"A",quantity:1.5},{...base,action:"receive_line",sku:"A",quantity:0},{...base,action:"receive_line",sku:"A",quantity:1000000000}])expect(()=>parseLiveTransferExecution(v)).toThrow();
 });
 it("restricts approval and dispatch to owner; receipt to owner or manager",()=>{
  expect(rwTransferExecutionRoleAllowed("owner","dispatch")).toBe(true);
  expect(rwTransferExecutionRoleAllowed("manager","approve")).toBe(false);
  expect(rwTransferExecutionRoleAllowed("manager","dispatch")).toBe(false);
  expect(rwTransferExecutionRoleAllowed("manager","receive_line")).toBe(true);
  expect(rwTransferExecutionRoleAllowed("staff","receive_line")).toBe(false);
 });
});
