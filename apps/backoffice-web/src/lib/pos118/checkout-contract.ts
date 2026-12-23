/** Candidate mixed-cart transport. The database, not this model, is authoritative. */
import type {Pick, Quote} from "./cashier-quote-model";
const MAX=999_999_999_999;
function row(value: unknown): Record<string,unknown> {
  if (!value || typeof value !== "object" || Array.isArray(value)) throw new Error("invalid_object");
  return value as Record<string,unknown>;
}
function exact(value:Record<string,unknown>,keys:string[]) {
  if(Object.keys(value).length!==keys.length || keys.some(k=>!Object.hasOwn(value,k))) throw new Error("invalid_keys");
}
function id(value:unknown):string {
  if(typeof value!=="string" || !/^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i.test(value)) throw new Error("invalid_id");
  return value.toLowerCase();
}
function int(value:unknown,min=0,max=MAX):number {
  if(typeof value!=="number" || !Number.isSafeInteger(value) || value<min || value>max) throw new Error("invalid_number");
  return value;
}
export type OrderLine={product_id:string;price_kind:"regular"|"special";quantity:number;policy_revision:number;selection:{choices:Pick[];expected_unit_satang:number}};
type CreateTerms={action:"create";request_id:string;lines:OrderLine[];discount_satang:number;expected_total_satang:number};
export type TakeawayCreateRequest=CreateTerms&{order_type:"takeaway"};
export type DineInCreateRequest=CreateTerms&{order_type:"dine_in";table_id:string};
export type CreateRequest=TakeawayCreateRequest|DineInCreateRequest;
export type CashRequest={action:"cash";request_id:string;order_id:string;paid_satang:number;cash_received_satang:number};
export type ReplaceRequest=Omit<TakeawayCreateRequest,"action">&{action:"replace";order_id:string};
export type VoidRequest={action:"void";order_id:string;expected_total_satang:number};
export type CheckoutRequest=CreateRequest|CashRequest|ReplaceRequest|VoidRequest;
export function parseCheckoutRequest(value:unknown):CheckoutRequest {
  const x=row(value);
  if(x.action==="void"){
    exact(x,["action","order_id","expected_total_satang"]);
    return {action:"void",order_id:id(x.order_id),expected_total_satang:int(x.expected_total_satang,1)};
  }
  if(x.action==="cash") {
    exact(x,["action","request_id","order_id","paid_satang","cash_received_satang"]);
    const paid=int(x.paid_satang,1),received=int(x.cash_received_satang,paid);
    return {action:"cash",request_id:id(x.request_id),order_id:id(x.order_id),paid_satang:paid,cash_received_satang:received};
  }
  if(x.action==="replace"){
    exact(x,["action","order_id","request_id","order_type","lines","discount_satang","expected_total_satang"]);
    const parsed=parseCheckoutRequest({action:"create",request_id:x.request_id,order_type:x.order_type,lines:x.lines,discount_satang:x.discount_satang,expected_total_satang:x.expected_total_satang});
    if(parsed.action!=="create"||parsed.order_type!=="takeaway")throw Error("invalid_replace");
    return {...parsed,action:"replace",order_id:id(x.order_id)};
  }
  // Dine-in requires the explicit table identity; takeaway must NOT carry it.
  // Scope, table availability and kitchen routing are independently verified in SQL.
  exact(x,["action","request_id","order_type","lines","discount_satang","expected_total_satang",...(x.order_type==="dine_in"?["table_id"]:[])]);
  if(x.action!=="create" || (x.order_type!=="takeaway"&&x.order_type!=="dine_in") || !Array.isArray(x.lines) || x.lines.length<1 || x.lines.length>100) throw new Error("invalid_order");
  const lines:OrderLine[]=x.lines.map(raw=>{
    const l=row(raw),s=row(l.selection);
    exact(l,["product_id","price_kind","quantity","policy_revision","selection"]);exact(s,["choices","expected_unit_satang"]);
    if(l.price_kind!=="regular"&&l.price_kind!=="special") throw new Error("invalid_kind");
    const quantity=int(l.quantity,1,999), revision=int(l.policy_revision,0,Number.MAX_SAFE_INTEGER), unit=int(s.expected_unit_satang);
    if(revision===0) {
      if(!Array.isArray(s.choices)||s.choices.length!==0) throw new Error("unconfigured_choices");
      return {product_id:id(l.product_id),price_kind:l.price_kind,quantity,policy_revision:0,selection:{choices:[],expected_unit_satang:unit}};
    }
    if(!Array.isArray(s.choices)||s.choices.length>100)throw new Error("invalid_choices");
    const choices=s.choices.map(raw=>{const c=row(raw);exact(c,["ingredient_id","quantity"]);return {ingredient_id:id(c.ingredient_id),quantity:int(c.quantity,1,99)};});
    if(new Set(choices.map(c=>c.ingredient_id)).size!==choices.length)throw new Error("duplicate_choice");
    return {product_id:id(l.product_id),price_kind:l.price_kind,quantity,policy_revision:revision,selection:{choices,expected_unit_satang:unit}};
  });
  const subtotal=lines.reduce((sum,l)=>int(sum+int(l.quantity*l.selection.expected_unit_satang)),0);
  const discount=int(x.discount_satang,0,subtotal), total=int(x.expected_total_satang,1);
  if(subtotal-discount!==total) throw new Error("stale_total");
  const terms={action:"create" as const,request_id:id(x.request_id),lines,discount_satang:discount,expected_total_satang:total};
  return x.order_type==="dine_in"?{...terms,order_type:"dine_in",table_id:id(x.table_id)}:{...terms,order_type:"takeaway"};
}
export function parseVoided(value:unknown,request:VoidRequest){
 const x=row(value);
 if(x.status!=="cancelled"||id(x.order_id)!==request.order_id||int(x.total_satang,1)!==request.expected_total_satang||
    typeof x.already_cancelled!=="boolean")throw Error("void_mismatch");
 return {status:"cancelled" as const,order_id:request.order_id,total_satang:request.expected_total_satang,already_cancelled:x.already_cancelled,
   restored_ingredient_count:int(x.restored_ingredient_count),restored_quantity:int(x.restored_quantity)};
}
export function parseCreated(value:unknown,request:CreateRequest|ReplaceRequest) {
  const x=row(value);
  if(typeof x.duplicate_request!=="boolean" || !["queued","completed","cancelled"].includes(String(x.status)) || int(x.total_satang,1)!==request.expected_total_satang) throw new Error("order_mismatch");
  if(!x.duplicate_request && x.status!=="queued")throw new Error("order_state");
  if(request.action==="replace"&&(id(x.original_order_id)!==request.order_id||id(x.order_id)===request.order_id))throw Error("replacement_mismatch");
  return {order_id:id(x.order_id),total_satang:request.expected_total_satang,status:String(x.status),duplicate_request:x.duplicate_request};
}
export function parsePaid(value:unknown,request:CashRequest,expectedOrderType:"takeaway"|"dine_in"="takeaway") {
  const x=row(value),r=row(x.receipt);
  if(x.status!=="completed" || typeof x.duplicate_request!=="boolean" || id(x.order_id)!==request.order_id ||
     int(x.total_satang,1)!==request.paid_satang || int(x.paid_satang,1)!==request.paid_satang ||
     id(r.order_id)!==request.order_id || r.order_type!==expectedOrderType || r.method!=="cash" || typeof r.order_no!=="string" || !r.order_no ||
     typeof r.paid_at_iso!=="string" || !Number.isFinite(Date.parse(r.paid_at_iso)) ||
     int(r.total_satang,1)!==request.paid_satang || int(r.paid_satang,1)!==request.paid_satang ||
     int(r.tax_satang)!==0 || int(r.cash_received_satang)!==request.cash_received_satang ||
     int(r.change_satang)!==request.cash_received_satang-request.paid_satang ||
     !Array.isArray(r.lines)||r.lines.length<1||r.lines.length>100) throw new Error("receipt_mismatch");
  const seen=new Set<string>();
  const items=r.lines.map(raw=>{
    const l=row(raw),itemId=id(l.item_id);
    if(seen.has(itemId)||typeof l.name!=="string"||!l.name.trim()||l.name.length>500||
       (l.notes!==null&&(typeof l.notes!=="string"||l.notes.length>32768))) throw new Error("receipt_line_invalid");
    seen.add(itemId);
    const qty=int(l.quantity,1,999),unit=int(l.unit_satang),total=int(l.line_total_satang);
    if(qty*unit!==total) throw new Error("receipt_line_total");
    return {product_name:l.name,quantity:qty,unit_price:unit/100,line_total:total/100,note:l.notes as string|null,total_satang:total};
  });
  const subtotal=int(r.subtotal_satang),discount=int(r.discount_satang,0,subtotal);
  if(items.reduce((a,l)=>int(a+l.total_satang),0)!==subtotal || subtotal-discount!==request.paid_satang) throw new Error("receipt_total_mismatch");
  return {
    duplicate_request:x.duplicate_request,
    order:{id:request.order_id,order_type:expectedOrderType,order_no:r.order_no,paid_at_iso:r.paid_at_iso,total_amount:request.paid_satang/100,discount_amount:discount/100,cash_received:request.cash_received_satang/100,change_amount:(request.cash_received_satang-request.paid_satang)/100},
    items:items.map(({product_name,quantity,unit_price,line_total,note})=>({product_name,quantity,unit_price,line_total,note}))
  };
}

/** UI recovery model: exact request IDs; never auto-retry writes. */

export type Product={id:string;name:string;regular_satang:number;special_satang:number|null};
export type CartLine={local_id:string;name:string;choice_labels:string[];line:OrderLine};
export type Ready={kind:"ready";order_id:string;total_satang:number;source?:CreateRequest|ReplaceRequest;direct_food?:true};
export type Pending={kind:"create";request:CreateRequest}|{kind:"direct_create";request:CreateRequest}|{kind:"cash";request:CashRequest}|{kind:"replace";request:ReplaceRequest;original:Ready}|{kind:"void";request:VoidRequest}|{kind:"transfer";request:TransferTerms}|{kind:"direct_void";request:DirectCancelTerms;original:Ready};
export type Recovery=Ready|Pending|{kind:"confirmed";request:CashRequest}|{kind:"transfer_confirmed";request:TransferTerms}|{kind:"transfer_reference_rejected";request:TransferTerms}|{kind:"direct_voided";request:DirectCancelTerms;original:Ready}|{kind:"voided";request:VoidRequest}|{kind:"check_history";order_id:string};

export function quoteLine(p:Product,q:Quote,local_id:string,expectedOrderType:"takeaway"|"dine_in"="takeaway"):CartLine{
 if(q.product_id!==p.id||q.order_type!==expectedOrderType||!q.policy_revision)throw Error("quote_context");
 return {local_id,name:p.name,choice_labels:q.choices.map(c=>c.name+" × "+c.quantity),
   line:{product_id:p.id,price_kind:q.price_kind,quantity:q.quantity,policy_revision:q.policy_revision,
    selection:{choices:q.choices.map(c=>({ingredient_id:c.ingredient_id,quantity:c.quantity})),expected_unit_satang:q.unit_satang}}};
}
export function fixedLine(p:Product,kind:"regular"|"special",quantity:number,local_id:string):CartLine{
 const price=kind==="regular"?p.regular_satang:p.special_satang;if(price===null)throw Error("missing_price");
 return {local_id,name:p.name,choice_labels:[],line:{product_id:p.id,price_kind:kind,quantity,policy_revision:0,selection:{choices:[],expected_unit_satang:int(price)}}};
}
export function newCreate(lines:CartLine[],request_id:string,tableId?:string):CreateRequest{
 const subtotal=lines.reduce((a,l)=>int(a+int(l.line.quantity*l.line.selection.expected_unit_satang)),0);
 const request=parseCheckoutRequest({action:"create",request_id,order_type:tableId?"dine_in":"takeaway",...(tableId?{table_id:tableId}:{}),lines:lines.map(l=>l.line),discount_satang:0,expected_total_satang:subtotal});
 if(request.action!=="create")throw Error("invalid_create");return request;
}
export function newCash(order:Ready,received:number,request_id:string):CashRequest{
 const request=parseCheckoutRequest({action:"cash",request_id,order_id:order.order_id,paid_satang:order.total_satang,cash_received_satang:received});
 if(request.action!=="cash")throw Error("invalid_cash");return request;
}
export function newReplacement(order:Ready,lines:CartLine[],request_id:string):ReplaceRequest{
 if(order.direct_food||order.source?.order_type==="dine_in")throw Error("dine_in_revision_not_released");
 const request=parseCheckoutRequest({...newCreate(lines,request_id),action:"replace",order_id:order.order_id});
 if(request.action!=="replace")throw Error("invalid_replacement");return request;
}
export function onCreated(response:unknown,request:CreateRequest|ReplaceRequest):Recovery{
 const result=parseCreated(response,request);
 return result.status==="queued"?{kind:"ready",order_id:result.order_id,total_satang:result.total_satang,source:request}:{kind:"check_history",order_id:result.order_id};
}
export function parseRecovery(value:unknown):Recovery{
 const x=row(value);
 if(x.kind==="ready"){
  const ready:Ready={kind:"ready",order_id:id(x.order_id),total_satang:int(x.total_satang,1)};
  if(x.source!==undefined){
   const source=parseCheckoutRequest(x.source);
   if(source.action==="cash"||source.action==="void"||source.expected_total_satang!==ready.total_satang||
      (source.action==="replace"&&source.order_id===ready.order_id))throw Error("invalid_ready_source");
   ready.source=source;
  }
  if(x.direct_food!==undefined){if(x.direct_food!==true||ready.source?.action!=="create")throw Error("invalid_direct_food");ready.direct_food=true;}
  return ready;
 }
 if(x.kind==="direct_create"){
  exact(x,["kind","request"]);const request=parseCheckoutRequest(x.request);
  if(request.action!=="create")throw Error("invalid_recovery");return {kind:"direct_create",request};
 }
 if(x.kind==="transfer"||x.kind==="transfer_confirmed"||x.kind==="transfer_reference_rejected"){
  exact(x,["kind","request"]);return {kind:x.kind,request:parseTransferTerms(x.request)};
 }
 if(x.kind==="direct_void"||x.kind==="direct_voided"){
  const request=parseDirectCancelTerms(x.request);
  exact(x,["kind","request","original"]);const original=parseRecovery(x.original);
  if(original.kind!=="ready"||!original.direct_food||original.order_id!==request.order_id||original.total_satang!==request.expected_total_satang)throw Error("invalid_original");
  return {kind:x.kind,request,original};
 }
 if(x.kind==="replace"){
  exact(x,["kind","request","original"]);
  if(row(x.original).kind!=="ready")throw Error("invalid_original");
  const request=parseCheckoutRequest(x.request),original=parseRecovery(x.original);
  if(request.action!=="replace"||original.kind!=="ready"||original.direct_food||request.order_id!==original.order_id)throw Error("invalid_recovery");
  return {kind:"replace",request,original};
 }
 if(x.kind==="void"||x.kind==="voided"){
  exact(x,["kind","request"]);
  const request=parseCheckoutRequest(x.request);
  if(request.action!=="void")throw Error("invalid_recovery");
  return {kind:x.kind,request};
 }
 if(x.kind==="check_history")return {kind:"check_history",order_id:id(x.order_id)};
 if(x.kind==="confirmed"){
  exact(x,["kind","request"]);
  const request=parseCheckoutRequest(x.request);
  if(request.action!=="cash")throw Error("invalid_recovery");
  return {kind:"confirmed",request};
 }
 if(x.kind==="create"||x.kind==="cash"){
  const request=parseCheckoutRequest(x.request);
  if(request.action!==x.kind)throw Error("invalid_recovery");
  if(request.action==="create")return {kind:"create",request};
  if(request.action==="cash")return {kind:"cash",request};
  throw Error("invalid_recovery");
 }
 throw Error("invalid_recovery");
}
export function readCashInput(input:string):number{
 if(!/^\d{1,10}(\.\d{1,2})?$/.test(input.trim()))throw Error("invalid_cash");
 const [whole,frac=""]=input.trim().split(".");
 return int(Number(whole)*100+Number(frac.padEnd(2,"0")));
}
function bahtToSatang(x:unknown):number{
 if(typeof x!=="number"||!Number.isFinite(x)||Math.abs(x*100-Math.round(x*100))>0.0001)throw Error("invalid_baht");
 return int(Math.round(x*100));
}
export function cashConfirmation(value:unknown,request:CashRequest){
 const x=row(value),r=row(x.receipt);
 if(id(x.order_id)!==request.order_id||id(r.id)!==request.order_id||x.paid_satang!==request.paid_satang||
    typeof x.duplicate_request!=="boolean"||x.print_status!==(x.duplicate_request?"check_existing":"deferred")||
    bahtToSatang(r.total_amount)!==request.paid_satang||
    bahtToSatang(r.cash_received)!==request.cash_received_satang||
    bahtToSatang(r.change_amount)!==request.cash_received_satang-request.paid_satang||
    typeof r.order_no!=="string"||!r.order_no||typeof r.paid_at_iso!=="string"||!Number.isFinite(Date.parse(r.paid_at_iso))||
    !Array.isArray(r.items)||!r.items.length||r.items.length>100)throw Error("receipt_mismatch");
 const items=r.items.map(v=>{
  const i=row(v);if(typeof i.product_name!=="string"||!i.product_name||typeof i.quantity!=="number"||!Number.isSafeInteger(i.quantity)||i.quantity<=0||
   typeof i.unit_price!=="number"||typeof i.line_total!=="number"||(i.note!==null&&typeof i.note!=="string"))throw Error("receipt_line");
  const unit=bahtToSatang(i.unit_price),line=bahtToSatang(i.line_total);
  if(unit*i.quantity!==line)throw Error("receipt_line_total");
  return {name:i.product_name,quantity:i.quantity,total_satang:line,note:i.note as string|null};
 });
 const discount=int(bahtToSatang(r.discount_amount));
 if(items.reduce((sum,i)=>int(sum+i.total_satang),0)-discount!==request.paid_satang)throw Error("receipt_total");
 return {order_no:r.order_no,items,paid_satang:request.paid_satang,cash_received_satang:request.cash_received_satang,
   change_satang:request.cash_received_satang-request.paid_satang,print_status:x.print_status};
}
export function parseTakeawayProducts(value:unknown):Product[]{
 if(!Array.isArray(value)||value.length<1||value.length>100)throw Error("invalid_catalog");
 const products=value.map(raw=>{
  const p=row(raw);exact(p,["id","name","regular_satang","special_satang"]);
  if(typeof p.name!=="string"||!p.name.trim()||p.name.length>500)throw Error("invalid_name");
  return {id:id(p.id),name:p.name,regular_satang:int(p.regular_satang),special_satang:p.special_satang===null?null:int(p.special_satang)};
 });
 if(new Set(products.map(p=>p.id)).size!==products.length)throw Error("duplicate_product");
 return products;
}
/** Only a scoped, explicitly unsupported menu permits recovery-only mode.
 * An authorization, transport or malformed response still fails closed. */
export function parseTakeawayCatalogResult(result:{data:unknown;error:{code?:string;message?:string}|null}):Product[]|null{
 if(result.error){
  if(result.error.code==="P0001"&&result.error.message==="POS118_CATALOG_UNSUPPORTED")return null;
  throw Error("pos118_catalog_unavailable");
 }
 return parseTakeawayProducts(result.data);
}
export type AvailableTable={id:string;label:string};
export function parseAvailableTables(value:unknown):AvailableTable[]{
 if(!Array.isArray(value)||value.length>100)throw Error("invalid_table_catalog");
 const tables=value.map(raw=>{
  const x=row(raw);exact(x,["id","code","name"]);
  const label=(v:unknown)=>{if(v===null)return "";if(typeof v!=="string"||v.length>250)throw Error("invalid_table_label");return v.trim();};
  const code=label(x.code),name=label(x.name);
  if(!code&&!name)throw Error("invalid_table_label");
  return {id:id(x.id),label:code&&name&&code!==name?code+" · "+name:code||name};
 });
 if(new Set(tables.map(t=>t.id)).size!==tables.length)throw Error("duplicate_table");
 return tables;
}

/** Manager-only full cash refund transport, never store raw PIN in recovery. */
export type RefundTerms={order_id:string;request_id:string;refund_satang:number;return_stock:boolean;reason:string};
export type RefundRequest={action:"quote";order_no:string}|{action:"summary"}|
 ({action:"prepare";manager_pin:string}&RefundTerms)|({action:"finish";cash_returned:true}&RefundTerms);
export function parseRefundTerms(value:unknown):RefundTerms{
 const x=row(value);exact(x,["order_id","request_id","refund_satang","return_stock","reason"]);
 if(typeof x.return_stock!=="boolean"||typeof x.reason!=="string"||
    x.reason.trim().length<1||x.reason.trim().length>500)throw Error("invalid_refund");
 return {order_id:id(x.order_id),request_id:id(x.request_id),refund_satang:int(x.refund_satang,1),
    return_stock:x.return_stock,reason:x.reason.trim()};
}
export function parseRefundRequest(value:unknown):RefundRequest{
 const x=row(value);
 if(x.action==="summary"){exact(x,["action"]);return {action:"summary"};}
 if(x.action==="quote"){
  exact(x,["action","order_no"]);
  if(typeof x.order_no!=="string"||x.order_no.trim().length<1||x.order_no.trim().length>200)throw Error("invalid_order_no");
  return {action:"quote",order_no:x.order_no.trim()};
 }
 const {action,manager_pin,cash_returned,...terms}=x;
 if(action==="prepare"&&Object.hasOwn(x,"manager_pin")&&!Object.hasOwn(x,"cash_returned")){
  if(typeof manager_pin!=="string"||manager_pin.trim().length<4||manager_pin.trim().length>32)throw Error("invalid_pin");
  return {action,...parseRefundTerms(terms),manager_pin:manager_pin.trim()};
 }
 if(action==="finish"&&cash_returned===true&&!Object.hasOwn(x,"manager_pin"))return {action,...parseRefundTerms(terms),cash_returned:true};
 throw Error("invalid_refund");
}
export function parseRefundQuote(value:unknown){
 const x=row(value);
 if(typeof x.order_no!=="string"||!x.order_no.trim()||x.order_no.length>200)throw Error("invalid_order_no");
 if(x.status==="pending")return {status:"pending" as const,order_no:x.order_no,terms:parseRefundTerms(x.terms)};
 if(x.status!=="eligible")throw Error("invalid_refund_quote");
 return {status:"eligible" as const,order_id:id(x.order_id),order_no:x.order_no,refund_satang:int(x.refund_satang,1)};
}
export function parseRefundSummary(value:unknown){
 const x=row(value),gross=int(x.candidate_gross_cash_satang),refund=int(x.recorded_cash_refund_satang);
 const all=int(x.gross_cash_satang,gross),transfer=int(x.gross_transfer_satang);
 const opening=x.opening_cash_satang===null?null:int(x.opening_cash_satang);
 const net=all-refund,expected=opening===null?null:opening+net;
 if(x.candidate_net_cash_satang!==gross-refund||x.net_cash_satang!==net||
    x.opening_plus_net_sales_cash_satang!==expected||(expected!==null&&!Number.isSafeInteger(expected)))
  throw Error("refund_summary_mismatch");
 return {shift_id:id(x.shift_id),candidate_gross_cash_satang:gross,recorded_cash_refund_satang:refund,
  candidate_net_cash_satang:gross-refund,unreconciled_count:int(x.unreconciled_count),gross_cash_satang:all,
  gross_transfer_satang:transfer,net_cash_satang:net,opening_cash_satang:opening,opening_plus_net_sales_cash_satang:expected};
}
export function parseRefundReservation(value:unknown,terms:RefundTerms){
 const x=row(value);
 if(x.status==="pin_rejected")return {status:"pin_rejected" as const};
 if(x.status==="pin_limited")return {status:"pin_limited" as const,retry_after_seconds:int(x.retry_after_seconds,1,60)};
 if(x.status!=="reserved"||id(x.order_id)!==terms.order_id||id(x.request_id)!==terms.request_id||
    int(x.refund_satang,1)!==terms.refund_satang||x.return_stock!==terms.return_stock||typeof x.duplicate_request!=="boolean")
  throw Error("refund_reservation_mismatch");
 return {status:"reserved" as const,order_id:terms.order_id,request_id:terms.request_id,refund_satang:terms.refund_satang,return_stock:terms.return_stock,duplicate_request:x.duplicate_request};
}
export type RefundRecovery={stage:"prepare"|"reserved"|"finish";terms:RefundTerms};
export function parseRefundRecovery(value:unknown):RefundRecovery{
 const x=row(value);exact(x,["stage","terms"]);
 if(x.stage!=="prepare"&&x.stage!=="reserved"&&x.stage!=="finish")throw Error("invalid_refund_recovery");
 return {stage:x.stage,terms:parseRefundTerms(x.terms)};
}
export function parseRefundConfirmation(value:unknown,terms:RefundTerms){
 const x=row(value);
 if(x.status==="pin_rejected")return {status:"pin_rejected" as const};
 if(x.status==="pin_limited")return {status:"pin_limited" as const,retry_after_seconds:int(x.retry_after_seconds,1,60)};
 if(x.status!=="recorded")throw Error("refund_unconfirmed");
 const r=row(x.refund);
 if(id(r.order_id)!==terms.order_id||int(r.refund_satang,1)!==terms.refund_satang||
   r.return_stock!==terms.return_stock||typeof r.duplicate_request!=="boolean"||
   (terms.return_stock===false&&(r.restored_ingredient_count!==0||r.restored_quantity!==0)))throw Error("refund_mismatch");
 return {status:"recorded" as const,refund:{refund_id:id(r.refund_id),order_id:terms.order_id,
   refund_satang:terms.refund_satang,return_stock:terms.return_stock,duplicate_request:r.duplicate_request,
   restored_ingredient_count:int(r.restored_ingredient_count,0,1000000),restored_quantity:int(r.restored_quantity)}};
}

/** Direct food path is explicit in the persisted recovery kind. Never mix it
 * with the legacy create/replace workflow, or persist manager PIN in terms. */
export type TransferTerms={order_id:string;request_id:string;expected_total_satang:number;received_satang:number;reference_no:string;confirmed_received:true};
export type DirectCancelTerms={order_id:string;request_id:string;expected_total_satang:number;reason:string;no_funds_confirmed:true;kitchen_stopped_confirmed:boolean};
export type DirectFoodCommand={action:"create";request:CreateRequest}|{action:"transfer";request:TransferTerms}|{action:"cancel";request:DirectCancelTerms;manager_pin:string};
export function parseTransferTerms(value:unknown):TransferTerms{
 const x=row(value);exact(x,["order_id","request_id","expected_total_satang","received_satang","reference_no","confirmed_received"]);
 const due=int(x.expected_total_satang,1),received=int(x.received_satang,1);
 if(x.confirmed_received!==true||due!==received||typeof x.reference_no!=="string"||x.reference_no.length>150)throw Error("invalid_transfer");
 const reference=x.reference_no.trim().toUpperCase().replace(/[\s-]+/g,"");
 if(!/^[A-Z0-9]{4,100}$/.test(reference))throw Error("invalid_reference");
 return {order_id:id(x.order_id),request_id:id(x.request_id),expected_total_satang:due,received_satang:received,reference_no:reference,confirmed_received:true};
}
// Only after a definitive reference rejection and an explicit fresh human
// reconciliation. Amount and order stay immutable; never collect funds again.
export function correctRejectedTransfer(original:TransferTerms,requestId:string,reference:string,reconciled:boolean):TransferTerms{
 const next=parseTransferTerms({...original,request_id:requestId,reference_no:reference,confirmed_received:reconciled});
 if(next.request_id===original.request_id||next.reference_no===original.reference_no)throw Error("invalid_reference_correction");
 return next;
}
export function parseDirectCancelTerms(value:unknown):DirectCancelTerms{
 const x=row(value);exact(x,["order_id","request_id","expected_total_satang","reason","no_funds_confirmed","kitchen_stopped_confirmed"]);
 if(x.no_funds_confirmed!==true||typeof x.kitchen_stopped_confirmed!=="boolean"||typeof x.reason!=="string"||!x.reason.trim()||x.reason.trim().length>500)throw Error("invalid_cancel");
 return {order_id:id(x.order_id),request_id:id(x.request_id),expected_total_satang:int(x.expected_total_satang,1),reason:x.reason.trim(),no_funds_confirmed:true,kitchen_stopped_confirmed:x.kitchen_stopped_confirmed};
}
export function parseDirectFoodCommand(value:unknown):DirectFoodCommand{
 const x=row(value);
 if(x.action==="create"){exact(x,["action","request"]);const request=parseCheckoutRequest(x.request);
  if(request.action!=="create")throw Error("invalid_create");return {action:"create",request};}
 if(x.action==="transfer"){exact(x,["action","request"]);return {action:"transfer",request:parseTransferTerms(x.request)};}
 if(x.action==="cancel"){exact(x,["action","request","manager_pin"]);
  if(typeof x.manager_pin!=="string"||x.manager_pin.trim().length<4||x.manager_pin.trim().length>32)throw Error("invalid_pin");
  return {action:"cancel",request:parseDirectCancelTerms(x.request),manager_pin:x.manager_pin.trim()};}
 throw Error("invalid_direct_command");
}
export function parseDirectCreated(value:unknown,request:CreateRequest){
 const x=row(value),created=parseCreated(x,request);
 if(x.food_confirmation!==(created.duplicate_request?"check_existing":"queued"))throw Error("food_confirmation_mismatch");
 return {...created,food_confirmation:x.food_confirmation,print_job_id:id(x.print_job_id)};
}
export function onDirectCreated(value:unknown,request:CreateRequest):Recovery{
 const result=parseDirectCreated(value,request);
 return result.status==="queued"?{kind:"ready",order_id:result.order_id,total_satang:result.total_satang,source:request,direct_food:true}:{kind:"check_history",order_id:result.order_id};
}
export function parseDirectCancelled(value:unknown,request:DirectCancelTerms){
 const x=row(value);
 if(x.status==="pin_rejected"){exact(x,["status"]);return {status:"pin_rejected" as const};}
 if(x.status==="pin_limited"){exact(x,["status","retry_after_seconds"]);return {status:"pin_limited" as const,retry_after_seconds:int(x.retry_after_seconds,1,60)};}
 exact(x,["status","order_id","request_id","disposition","duplicate_request"]);
 if(x.status!=="cancelled"||id(x.order_id)!==request.order_id||id(x.request_id)!==request.request_id||
  typeof x.duplicate_request!=="boolean"||(x.disposition!=="suppressed_unattempted"&&x.disposition!=="manual_kitchen_stop")||
  (x.disposition==="manual_kitchen_stop"&&!request.kitchen_stopped_confirmed))throw Error("cancellation_mismatch");
 return {status:"cancelled" as const,order_id:request.order_id,request_id:request.request_id,disposition:x.disposition,duplicate_request:x.duplicate_request};
}
export function parseTransferPaid(value:unknown,request:TransferTerms,expectedOrderType:"takeaway"|"dine_in"){
 const x=row(value),r=row(x.receipt),paid=request.expected_total_satang;
 if(x.status!=="completed"||typeof x.duplicate_request!=="boolean"||id(x.order_id)!==request.order_id||
  int(x.total_satang,1)!==paid||int(x.paid_satang,1)!==paid||id(r.order_id)!==request.order_id||r.order_type!==expectedOrderType||
  r.method!=="bank_transfer"||r.reference_no!==request.reference_no||r.manual_confirmed!==true||
  typeof r.order_no!=="string"||!r.order_no||typeof r.paid_at_iso!=="string"||!Number.isFinite(Date.parse(r.paid_at_iso))||
  int(r.total_satang,1)!==paid||int(r.paid_satang,1)!==paid||int(r.tax_satang)!==0||int(r.cash_received_satang)!==0||int(r.change_satang)!==0||
  !Array.isArray(r.lines)||r.lines.length<1||r.lines.length>100)throw Error("transfer_receipt_mismatch");
 const seen=new Set<string>();
 const items=r.lines.map(raw=>{
  const l=row(raw),itemId=id(l.item_id);
  if(seen.has(itemId)||typeof l.name!=="string"||!l.name.trim()||l.name.length>500||
   (l.notes!==null&&(typeof l.notes!=="string"||l.notes.length>32768)))throw Error("receipt_line_invalid");
  seen.add(itemId);const qty=int(l.quantity,1,999),unit=int(l.unit_satang),total=int(l.line_total_satang);
  if(qty*unit!==total)throw Error("receipt_line_total");
  return {product_name:l.name,quantity:qty,unit_price:unit/100,line_total:total/100,note:l.notes as string|null,total_satang:total};
 });
 const subtotal=int(r.subtotal_satang),discount=int(r.discount_satang,0,subtotal);
 if(items.reduce((a,l)=>int(a+l.total_satang),0)!==subtotal||subtotal-discount!==paid)throw Error("receipt_total_mismatch");
 return {duplicate_request:x.duplicate_request,order:{id:request.order_id,order_type:expectedOrderType,order_no:r.order_no,paid_at_iso:r.paid_at_iso,total_amount:paid/100,discount_amount:discount/100,cash_received:0,change_amount:0,method:"bank_transfer" as const,reference_no:request.reference_no},
  items:items.map(({product_name,quantity,unit_price,line_total,note})=>({product_name,quantity,unit_price,line_total,note}))};
}
export function transferConfirmation(value:unknown,request:TransferTerms){
 const x=row(value),r=row(x.receipt);
 if(id(x.order_id)!==request.order_id||id(r.id)!==request.order_id||x.paid_satang!==request.expected_total_satang||
  typeof x.duplicate_request!=="boolean"||x.print_status!==(x.duplicate_request?"check_existing":"deferred")||
  r.method!=="bank_transfer"||r.reference_no!==request.reference_no||
  bahtToSatang(r.total_amount)!==request.expected_total_satang||bahtToSatang(r.cash_received)!==0||bahtToSatang(r.change_amount)!==0||
  typeof r.order_no!=="string"||!r.order_no||typeof r.paid_at_iso!=="string"||!Number.isFinite(Date.parse(r.paid_at_iso))||
  !Array.isArray(r.items)||!r.items.length||r.items.length>100)throw Error("transfer_receipt_mismatch");
 const items=r.items.map(v=>{
  const i=row(v);if(typeof i.product_name!=="string"||!i.product_name||(i.note!==null&&typeof i.note!=="string"))throw Error("receipt_line");
  const qty=int(i.quantity,1,999),unit=bahtToSatang(i.unit_price),line=bahtToSatang(i.line_total);
  if(qty*unit!==line)throw Error("receipt_line_total");
  return {name:i.product_name,quantity:qty,total_satang:line,note:i.note as string|null};
 });
 const discount=bahtToSatang(r.discount_amount);
 if(items.reduce((sum,i)=>int(sum+i.total_satang),0)-discount!==request.expected_total_satang)throw Error("receipt_total");
 return {order_no:r.order_no,items,paid_satang:request.expected_total_satang,cash_received_satang:0,change_satang:0,print_status:x.print_status,method:"bank_transfer" as const,reference_no:request.reference_no};
}
