/** Candidate mixed-cart transport. The database, not this model, is authoritative. */
import type {Pick} from "./cashier-quote-model";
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
export type CreateRequest={action:"create";request_id:string;order_type:"takeaway";lines:OrderLine[];discount_satang:number;expected_total_satang:number};
export type CashRequest={action:"cash";request_id:string;order_id:string;paid_satang:number;cash_received_satang:number};
export type CheckoutRequest=CreateRequest|CashRequest;
export function parseCheckoutRequest(value:unknown):CheckoutRequest {
  const x=row(value);
  if(x.action==="cash") {
    exact(x,["action","request_id","order_id","paid_satang","cash_received_satang"]);
    const paid=int(x.paid_satang,1),received=int(x.cash_received_satang,paid);
    return {action:"cash",request_id:id(x.request_id),order_id:id(x.order_id),paid_satang:paid,cash_received_satang:received};
  }
  exact(x,["action","request_id","order_type","lines","discount_satang","expected_total_satang"]);
  // Table session, kitchen delta, tax and other tender paths are not released here.
  if(x.action!=="create" || x.order_type!=="takeaway" || !Array.isArray(x.lines) || x.lines.length<1 || x.lines.length>100) throw new Error("invalid_order");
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
  return {action:"create",request_id:id(x.request_id),order_type:"takeaway",lines,discount_satang:discount,expected_total_satang:total};
}
export function parseCreated(value:unknown,request:CreateRequest) {
  const x=row(value);
  if(typeof x.duplicate_request!=="boolean" || !["queued","completed","cancelled"].includes(String(x.status)) || int(x.total_satang,1)!==request.expected_total_satang) throw new Error("order_mismatch");
  if(!x.duplicate_request && x.status!=="queued")throw new Error("order_state");
  return {order_id:id(x.order_id),total_satang:request.expected_total_satang,status:String(x.status),duplicate_request:x.duplicate_request};
}
export function parsePaid(value:unknown,request:CashRequest) {
  const x=row(value),r=row(x.receipt);
  if(x.status!=="completed" || typeof x.duplicate_request!=="boolean" || id(x.order_id)!==request.order_id ||
     int(x.total_satang,1)!==request.paid_satang || int(x.paid_satang,1)!==request.paid_satang ||
     id(r.order_id)!==request.order_id || r.order_type!=="takeaway" || r.method!=="cash" || typeof r.order_no!=="string" || !r.order_no ||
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
    order:{id:request.order_id,order_no:r.order_no,paid_at_iso:r.paid_at_iso,total_amount:request.paid_satang/100,discount_amount:discount/100,cash_received:request.cash_received_satang/100,change_amount:(request.cash_received_satang-request.paid_satang)/100},
    items:items.map(({product_name,quantity,unit_price,line_total,note})=>({product_name,quantity,unit_price,line_total,note}))
  };
}
