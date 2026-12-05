import {describe,it,expect} from "vitest";
import {planRwSettlement,rwPaymentRecoveryState,type RwSettlementScope,type RwTransferRecord,type RwPayout,type RwBankCredit} from "../../src/lib/retail-wholesale/payment-settlement";
const uid=(n:number)=>"00000000-0000-0000-0000-"+String(n).padStart(12,"0");
const scope:RwSettlementScope={tenantId:uid(1),branchId:uid(11),merchantId:"fixture-merchant",bankAccountKey:"fixture-bank",currency:"THB"};
const paidAt="2026-12-03T05:00:00.000Z",settledAt="2026-12-03T06:00:00.000Z",creditedAt="2026-12-03T07:00:00.000Z";
const transfers:RwTransferRecord[]=[{...scope,requestId:uid(21),providerReference:"test-1",amountMinor:1000,paidAt,state:"consumed",orderId:uid(31)},{...scope,requestId:uid(22),providerReference:"test-2",amountMinor:2500,paidAt,state:"consumed",orderId:uid(32)}];
const payout:RwPayout={...scope,payoutReference:"payout-1",settledAt,lines:[{providerReference:"test-1",grossMinor:1000,feeMinor:20},{providerReference:"test-2",grossMinor:2500,feeMinor:30}],grossMinor:3500,feeMinor:50,netMinor:3450};
const bank:RwBankCredit={...scope,bankReference:"bank-1",payoutReference:"payout-1",creditedAt,amountMinor:3450};
const input={scope,transfers,payout,bank,accounts:{bank:uid(41),feeExpense:uid(42),clearing:uid(43)},priorClaims:[]};
describe("RW payment settlement proposal",()=>{
 it("reconciles exact transfer amount, payout fees and actual bank credit, not sales again",()=>{
 const p=planRwSettlement(input);
 expect(p).toMatchObject({debitTotalMinor:3500,creditTotalMinor:3500,posted:false,checkoutAuthorized:false,duplicate:false,requiresIndependentSourceVerification:true});
 expect(p.journal).toEqual([{accountId:uid(41),debitMinor:3450,creditMinor:0,role:"bank"},{accountId:uid(42),debitMinor:50,creditMinor:0,role:"fee_expense"},{accountId:uid(43),debitMinor:0,creditMinor:3500,role:"provider_clearing"}]);
 expect(planRwSettlement({...input,transfers:[...transfers].reverse(),payout:{...payout,lines:[...payout.lines].reverse()}})).toEqual(p);
 expect(planRwSettlement({...input,priorClaims:p.claims}).duplicate).toBe(true);
 });
 it("rejects partial registry, reused transfer or bank credit, changed payout data",()=>{
 const p=planRwSettlement(input);
 expect(()=>planRwSettlement({...input,priorClaims:p.claims.slice(0,1)})).toThrow("RW_SETTLEMENT_REPLAY_CONFLICT");
 expect(()=>planRwSettlement({...input,priorClaims:p.claims,payout:{...payout,payoutReference:"payout-2"},bank:{...bank,payoutReference:"payout-2",bankReference:"bank-2"}})).toThrow("RW_SETTLEMENT_REPLAY_CONFLICT");
 expect(()=>planRwSettlement({...input,priorClaims:p.claims,bank:{...bank,creditedAt:"2026-12-03T08:00:00.000Z"}})).toThrow("RW_SETTLEMENT_REPLAY_CONFLICT");
 });
 it("rejects invalid scope, money, time, incomplete and unconsumed funds",()=>{
 for(const v of [
 {...input,bank:{...bank,amountMinor:3449}},
 {...input,bank:{...bank,bankAccountKey:"other"}},
 {...input,payout:{...payout,merchantId:"other"}},
 {...input,payout:{...payout,lines:[payout.lines[0],payout.lines[0]]}},
 {...input,payout:{...payout,feeMinor:50.1}},
 {...input,transfers:[{...transfers[0],state:"confirmed_unconsumed" as const,orderId:null},transfers[1]]},
 {...input,transfers:[{...transfers[0],amountMinor:999},transfers[1]]},
 {...input,transfers:[transfers[0]]},
 {...input,bank:{...bank,creditedAt:paidAt}},
 {...input,accounts:{...input.accounts,bank:input.accounts.clearing}}
 ])expect(()=>planRwSettlement(v)).toThrow();
 });
 it("never turns timeout or paid-but-uncommitted into retry permission",()=>{
 expect(rwPaymentRecoveryState({providerStatus:"paid",checkoutStatus:"not_committed",expired:true})).toBe("funds_received_recovery_required");
 expect(rwPaymentRecoveryState({providerStatus:"unknown",checkoutStatus:"unknown",expired:true})).toBe("review_required");
 expect(rwPaymentRecoveryState({providerStatus:"paid",checkoutStatus:"committed",expired:false})).toBe("reconcile_payout");
 });
});
