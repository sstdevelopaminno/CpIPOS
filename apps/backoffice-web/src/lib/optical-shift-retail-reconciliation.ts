/** Pure, fail-closed validation of the retail side of a CUSTOM Optical daily shift.
 * Work-order deposits are deliberately not inputs to this function.
 */
type Money = number | string | null;
export type OpticalRetailOrder = {
  id:string; status:string; created_at:string; payment_completed_at:string|null;
  total_amount:Money; grand_total:Money; paid_total:Money; metadata:unknown;
};
export type OpticalRetailPayment = {
  order_id:string|null; method:string; amount:Money; status:string|null;
  created_at:string; received_at:string|null; shift_id:string|null; metadata:unknown;
};
function minor(value:Money):number|null {
  if(value===null || (typeof value==="string" && value.trim()==="")) return null;
  const n=Number(value), cents=Math.round(n*100);
  return Number.isFinite(n)&&n>=0&&Number.isSafeInteger(cents)&&Math.abs(n-cents/100)<1e-7 ? cents:null;
}
function currency(metadata:unknown):unknown {
  return metadata && typeof metadata==="object" && !Array.isArray(metadata)
    ? (metadata as Record<string,unknown>).currency_code:undefined;
}
export function reconcileOpticalRetailShift(args:{
  orders:OpticalRetailOrder[]; payments:OpticalRetailPayment[]; shiftId:string;
  currency:string; openedAt:string; cutoffAt:Date;
}):{ok:true;cash:number;transfer:number}|{ok:false;reason:string} {
  const fail=(reason:string)=>({ok:false as const,reason});
  const opened=Date.parse(args.openedAt), cutoff=args.cutoffAt.getTime();
  const inWindow=(value:string|null)=>value!==null&&Number.isFinite(Date.parse(value))&&Date.parse(value)>=opened&&Date.parse(value)<cutoff;
  if(!Number.isFinite(opened)||!Number.isFinite(cutoff)||opened>=cutoff||
    !["LAK","THB"].includes(args.currency)) return fail("invalid_shift_context");
  const grouped=new Map<string,OpticalRetailPayment[]>();
  const orderIds=new Set(args.orders.map(o=>o.id));
  if(orderIds.size!==args.orders.length) return fail("duplicate_order");
  for(const payment of args.payments){
    if(!payment.order_id||!orderIds.has(payment.order_id)) return fail("unmatched_payment");
    const group=grouped.get(payment.order_id)??[];
    group.push(payment);grouped.set(payment.order_id,group);
  }
  let cash=0,transfer=0;
  for(const order of args.orders){
    const payments=grouped.get(order.id)??[];
    if(!inWindow(order.created_at))return fail("order_outside_shift");
    if(order.status==="cancelled"){
      // A cancelled order with no financial event needs no invented currency.
      if(payments.length||minor(order.paid_total)!==0||order.payment_completed_at!==null)
        return fail("cancelled_order_payment_evidence");
      continue;
    }
    if(order.status!=="completed")return fail("pending_order");
    if(currency(order.metadata)!==args.currency)return fail("order_currency_unverified");
    const total=minor(order.grand_total),quoted=minor(order.total_amount),recorded=minor(order.paid_total);
    if(total===null||quoted===null||recorded===null||Math.abs(recorded-total)>1||Math.abs(quoted-total)>1||!inWindow(order.payment_completed_at))
      return fail("order_total_or_completion_unverified");
    let paid=0;
    for(const payment of payments){
      const amount=minor(payment.amount), paymentCurrency=currency(payment.metadata);
      if(amount===null||amount<=0||payment.status!=="paid"||
        (payment.method!=="cash"&&payment.method!=="bank_transfer")||
        (payment.shift_id!==null&&payment.shift_id!==args.shiftId)||
        (paymentCurrency!==undefined&&paymentCurrency!==args.currency)||
        !inWindow(payment.created_at)||!inWindow(payment.received_at))
        return fail("payment_needs_review");
      paid+=amount;
      if(payment.method==="cash")cash+=amount;else transfer+=amount;
      if(!Number.isSafeInteger(paid)||!Number.isSafeInteger(cash)||!Number.isSafeInteger(transfer))
        return fail("amount_out_of_range");
    }
    if(paid!==recorded)return fail("payment_total_mismatch");
  }
  return {ok:true,cash:cash/100,transfer:transfer/100};
}
