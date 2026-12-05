import {rwUuid} from "./canonical-boundary";
import {validateRwPromotionRules,quoteRwPromotionCart,type RwPromotionRule} from "./promotion-pricing";
import {parseRwCheckoutRequest} from "./checkout-request";
import type {RwQuotePolicy,RwQuoteRule} from "./checkout-quote";
export type RwCustomerGroup={id:string;name:string};
export type RwCustomerMembership={memberId:string;groupId:string};
export type RwPromotionConfig={revision:number;groups:RwCustomerGroup[];members:RwCustomerMembership[];promotions:RwPromotionRule[]};
const invalid=()=>{throw new Error("RW_INVALID_PROMOTION_CONFIG");};
function exact(v:unknown,keys:string[]):Record<string,unknown>{
 if(!v||typeof v!=="object"||Array.isArray(v)||Object.keys(v).length!==keys.length||keys.some(k=>!Object.hasOwn(v,k)))return invalid() as never;
 return v as Record<string,unknown>;
}
function revision(v:unknown){if(typeof v!=="number"||!Number.isSafeInteger(v)||v<0||v>2147483646)throw new Error("RW_PROMOTION_REVISION");return v;}
function groupKey(v:unknown){if(typeof v!=="string"||! /^[a-z0-9_-]{1,40}$/.test(v))throw new Error("RW_INVALID_GROUP");return v;}
function array(v:unknown,max:number):unknown[]{if(!Array.isArray(v)||v.length>max)throw new Error("RW_INVALID_PROMOTION_CONFIG");return v;}
export function parseRwPromotionConfig(value:unknown):RwPromotionConfig{
 const r=exact(value,["revision","groups","members","promotions"]),ids=new Set<string>(),names=new Set<string>(),membersSeen=new Set<string>();
 const groups=array(r.groups,50).map(v=>{
  const g=exact(v,["id","name"]),id=groupKey(g.id);
  if(typeof g.name!=="string"||g.name!==g.name.trim()||g.name.length<1||g.name.length>80||ids.has(id)||names.has(g.name.toLowerCase()))return invalid() as never;
  ids.add(id);names.add(g.name.toLowerCase());return {id,name:g.name};
 });
 const members=array(r.members,500).map(v=>{
  const m=exact(v,["memberId","groupId"]),memberId=rwUuid(m.memberId).toLowerCase(),groupId=groupKey(m.groupId);
  if(!ids.has(groupId)||membersSeen.has(memberId))return invalid() as never;
  membersSeen.add(memberId);return {memberId,groupId};
 });
 const promotions=validateRwPromotionRules(r.promotions).map(p=>{
  if(p.groupId!==null&&!ids.has(p.groupId))return invalid() as never;
  return {...p,productId:rwUuid(p.productId).toLowerCase()};
 });
 return {revision:revision(r.revision),groups,members,promotions};
}
export function parseRwPromotionQuoteRequest(value:unknown){
 const r=exact(value,["checkout","memberId","promotionRevision"]),checkout=parseRwCheckoutRequest(r.checkout);
 if(checkout.fiscal.bill_discount!==null||Object.keys(checkout.fiscal.line_discounts).length)throw new Error("RW_PROMOTION_STACKING_DENIED");
 return {checkout,memberId:r.memberId===null?null:rwUuid(r.memberId).toLowerCase(),promotionRevision:revision(r.promotionRevision)};
}
/** Server context comes from scoped database RPC, never from browser. */
export function quoteRwPersistedPromotion(input:unknown,scope:{tenantId:string;branchId:string},rules:RwQuoteRule[],policy:RwQuotePolicy,context:unknown){
 const request=parseRwPromotionQuoteRequest(input),req=request.checkout;
 const c=exact(context,["revision","memberId","groupId","promotions","asOf"]);
 if(c.revision!==request.promotionRevision||c.memberId!==request.memberId||typeof c.asOf!=="string"||(c.groupId!==null&&typeof c.groupId!=="string"))throw new Error("RW_PROMOTION_CONFLICT");
 if(policy.tenantId!==scope.tenantId||(policy.branchId!==null&&policy.branchId!==scope.branchId)||policy.id!==req.fiscal.policy_id||policy.revision!==req.fiscal.revision)throw new Error("RW_FISCAL_POLICY_CONFLICT");
 if(new Set(rules.map(r=>r.id)).size!==rules.length||req.lines.some(l=>rules.find(r=>r.id===l.product_id)?.revision!==l.revision))throw new Error("RW_CATALOG_CONFLICT");
 const q=quoteRwPromotionCart({rules,cart:req.lines.map(l=>({productId:l.product_id,unit:l.unit as "piece"|"pack"|"carton",quantity:l.quantity})),mode:req.price_mode,promotions:c.promotions,context:{asOf:c.asOf,groupId:c.groupId},vat:policy.vat,maxDiscountBps:policy.maxDiscountBps});
 return {...q,requestId:req.request_id,memberId:request.memberId,promotionRevision:request.promotionRevision,expectedMatches:req.expected_minor===q.fiscal.grandTotalMinor,readOnly:true as const,stockReserved:false as const};
}

export function parseRwMemberSearch(value:unknown){
 const r=exact(value,["kind","query"]);
 if(r.kind!=="name"&&r.kind!=="phone")throw new Error("RW_MEMBER_SEARCH_INVALID");
 if(typeof r.query!=="string")throw new Error("RW_MEMBER_SEARCH_INVALID");
 const query=r.query.trim();
 if(query.length<2||query.length>80||(r.kind==="phone"&&!/^[0-9]{7,15}$/.test(query)))throw new Error("RW_MEMBER_SEARCH_INVALID");
 return {kind:r.kind,query};
}
export function parseRwMemberSearchResults(value:unknown){
 if(!Array.isArray(value)||value.length>20)throw new Error("RW_MEMBER_SEARCH_INVALID");
 const seen=new Set<string>();
 return value.map(v=>{
  const row=exact(v,["id","name","phoneLast4"]),id=rwUuid(row.id).toLowerCase();
  if(seen.has(id)||typeof row.name!=="string"||row.name.length>200||typeof row.phoneLast4!=="string"||!/^\d{0,4}$/.test(row.phoneLast4))throw new Error("RW_MEMBER_SEARCH_INVALID");
  seen.add(id);return {id,name:row.name,phoneLast4:row.phoneLast4};
 });
}
