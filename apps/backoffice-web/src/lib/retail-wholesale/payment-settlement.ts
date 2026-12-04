import {createHash} from "node:crypto";

/** Normalized server-side inputs, NOT the INET wire protocol. This planner
 * cannot authenticate provider/bank data. Never expose as a browser API or
 * use its output to authorize checkout or automatic GL posting. */
export type RwSettlementScope={tenantId:string;branchId:string;merchantId:string;bankAccountKey:string;currency:"THB"};
export type RwTransferRecord=RwSettlementScope&{requestId:string;providerReference:string;amountMinor:number;paidAt:string;state:"confirmed_unconsumed"|"consumed"|"unknown";orderId:string|null};
export type RwPayoutLine={providerReference:string;grossMinor:number;feeMinor:number};
export type RwPayout=RwSettlementScope&{payoutReference:string;settledAt:string;lines:RwPayoutLine[];grossMinor:number;feeMinor:number;netMinor:number};
export type RwBankCredit=RwSettlementScope&{bankReference:string;payoutReference:string;creditedAt:string;amountMinor:number};
export type RwSettlementAccounts={bank:string;feeExpense:string;clearing:string};
export type RwSettlementClaim={key:string;fingerprint:string};
const MAX=999999999999;
function fail(code:string):never{throw new Error(code);}
function token(v:unknown){if(typeof v!=="string"||v.length<1||v.length>150||v!==v.trim()||/[\x00-\x1f\x7f]/.test(v))fail("RW_SETTLEMENT_INVALID_REFERENCE");return v;}
function uuid(v:unknown){const s=token(v);if(!/^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/.test(s))fail("RW_SETTLEMENT_INVALID_ID");return s;}
function minor(v:unknown,min=0){if(typeof v!=="number"||!Number.isSafeInteger(v)||v<min||v>MAX)fail("RW_SETTLEMENT_INVALID_AMOUNT");return v;}
function time(v:unknown){const s=token(v);if(!/^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}\.\d{3}Z$/.test(s)||!Number.isFinite(Date.parse(s))||new Date(s).toISOString()!==s)fail("RW_SETTLEMENT_INVALID_TIME");return Date.parse(s);}
function digest(v:unknown){return createHash("sha256").update(JSON.stringify(v)).digest("hex");}
function validateScope(s:RwSettlementScope){uuid(s.tenantId);uuid(s.branchId);token(s.merchantId);token(s.bankAccountKey);if(s.currency!=="THB")fail("RW_SETTLEMENT_CURRENCY");}
function same(a:RwSettlementScope,b:RwSettlementScope){validateScope(a);return a.tenantId===b.tenantId&&a.branchId===b.branchId&&a.merchantId===b.merchantId&&a.bankAccountKey===b.bankAccountKey&&a.currency===b.currency;}
function add(a:number,b:number){return minor(a+b);}
function key(kind:string,parts:string[]){return "rw-settlement:"+kind+":"+digest(parts);}
/** Checkout recovery is not settlement. Unknown, late, or confirmed but
 * unconsumed funds require operator reconciliation, never a replacement QR. */
export function rwPaymentRecoveryState(input:{providerStatus:"unknown"|"pending"|"paid"|"failed";checkoutStatus:"unknown"|"not_committed"|"committed";expired:boolean}){
 if(input.providerStatus==="paid"&&input.checkoutStatus==="committed")return "reconcile_payout" as const;
 if(input.providerStatus==="paid")return "funds_received_recovery_required" as const;
 if(input.checkoutStatus==="committed"||input.providerStatus==="unknown"||input.checkoutStatus==="unknown"||input.expired)return "review_required" as const;
 return input.providerStatus==="pending"?"await_verification" as const:"review_required" as const;
}
/** All-or-nothing payout proposal. One merchant, branch, currency and bank
 * credit per payout; multi-branch payouts, reversals, refund and fee VAT are
 * deliberately outside the contract. Prior claims must be supplied by a
 * trusted durable registry in a future integration; this is not a registry. */
export function planRwSettlement(input:{scope:RwSettlementScope;transfers:RwTransferRecord[];payout:RwPayout;bank:RwBankCredit;accounts:RwSettlementAccounts;priorClaims:RwSettlementClaim[]}){
 const {scope:s,transfers,payout:p,bank:b,accounts:a,priorClaims}=input;
 validateScope(s);
 if(!same(p,s)||!same(b,s))fail("RW_SETTLEMENT_SCOPE");
 const payoutRef=token(p.payoutReference),bankRef=token(b.bankReference);
 if(token(b.payoutReference)!==payoutRef)fail("RW_SETTLEMENT_BANK_REFERENCE");
 const settled=time(p.settledAt),credited=time(b.creditedAt);
 if(credited<settled)fail("RW_SETTLEMENT_TIME_ORDER");
 const bankAmount=minor(b.amountMinor,1),gross=minor(p.grossMinor,1),fee=minor(p.feeMinor),net=minor(p.netMinor,1);
 if(gross-fee!==net||net!==bankAmount)fail("RW_SETTLEMENT_BANK_AMOUNT");
 const accountIds=[uuid(a.bank),uuid(a.feeExpense),uuid(a.clearing)];
 if(new Set(accountIds).size!==3)fail("RW_SETTLEMENT_ACCOUNT_MAPPING");
 if(!Array.isArray(p.lines)||p.lines.length<1||p.lines.length>1000||!Array.isArray(transfers)||transfers.length!==p.lines.length)fail("RW_SETTLEMENT_LINE_COUNT");
 const byRef=new Map<string,RwTransferRecord>(),requests=new Set<string>(),orders=new Set<string>();
 for(const t of transfers){
  if(!same(t,s))fail("RW_SETTLEMENT_SCOPE");
  const ref=token(t.providerReference),requestId=uuid(t.requestId);minor(t.amountMinor,1);
  if(t.state!=="consumed"||!t.orderId)fail("RW_SETTLEMENT_UNCONSUMED_FUNDS");
  const orderId=uuid(t.orderId);
  if(time(t.paidAt)>settled)fail("RW_SETTLEMENT_TIME_ORDER");
  if(byRef.has(ref)||requests.has(requestId)||orders.has(orderId))fail("RW_SETTLEMENT_DUPLICATE_TRANSFER");
  byRef.set(ref,t);requests.add(requestId);orders.add(orderId);
 }
 let total=0,fees=0;
 const seen=new Set<string>();
 const lines=p.lines.map(l=>{
  const ref=token(l.providerReference),g=minor(l.grossMinor,1),f=minor(l.feeMinor);
  if(seen.has(ref))fail("RW_SETTLEMENT_DUPLICATE_TRANSFER");seen.add(ref);
  const t=byRef.get(ref);
  if(!t||t.amountMinor!==g||f>g)fail("RW_SETTLEMENT_LINE_MISMATCH");
  total=add(total,g);fees=add(fees,f);
  return {providerReference:ref,requestId:t.requestId,orderId:t.orderId,paidAt:t.paidAt,grossMinor:g,feeMinor:f};
 }).sort((x,y)=>x.providerReference<y.providerReference?-1:x.providerReference>y.providerReference?1:0);
 if(total!==gross||fees!==fee)fail("RW_SETTLEMENT_TOTAL_MISMATCH");
 // Reference claims are global within the provider merchant or bank account,
 // not tenant/branch-scoped. Reassignment to a different scope must conflict.
 const claims=[key("payout",["inet_nops",s.merchantId,payoutRef]),key("bank",[s.bankAccountKey,bankRef]),...lines.map(l=>key("transfer",["inet_nops",s.merchantId,l.providerReference]))].sort();
 const fingerprint=digest(["rw-settlement-v1",s.tenantId,s.branchId,s.merchantId,s.bankAccountKey,s.currency,payoutRef,bankRef,p.settledAt,b.creditedAt,gross,fee,net,accountIds,lines]);
 const known=new Map<string,string>();
 for(const c of priorClaims){if(known.has(c.key)||!/^rw-settlement:(payout|bank|transfer):[a-f0-9]{64}$/.test(c.key)||! /^[a-f0-9]{64}$/.test(c.fingerprint))fail("RW_SETTLEMENT_REGISTRY_INVALID");known.set(c.key,c.fingerprint);}
 const matches=claims.filter(k=>known.has(k));
 if(matches.some(k=>known.get(k)!==fingerprint)||matches.length>0&&matches.length!==claims.length)fail("RW_SETTLEMENT_REPLAY_CONFLICT");
 const journal=[{accountId:a.bank,debitMinor:net,creditMinor:0,role:"bank"},...(fee?[{accountId:a.feeExpense,debitMinor:fee,creditMinor:0,role:"fee_expense"}]:[]),{accountId:a.clearing,debitMinor:0,creditMinor:gross,role:"provider_clearing"}];
 return {postingKey:key("payout",["inet_nops",s.merchantId,payoutRef]),fingerprint,claims:claims.map(k=>({key:k,fingerprint})),duplicate:matches.length===claims.length,lines,journal,debitTotalMinor:gross,creditTotalMinor:gross,posted:false,requiresIndependentSourceVerification:true,checkoutAuthorized:false};
}
