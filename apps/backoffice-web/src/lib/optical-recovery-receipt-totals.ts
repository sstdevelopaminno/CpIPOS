type Snapshot={subtotal:unknown;total_amount:unknown;grand_total:unknown;discount_amount:unknown;gp_amount:unknown;tax_total:unknown;paid_total:unknown;cash_received:unknown;change_amount:unknown};
type Line={name:unknown;quantity:unknown;unit_price:unknown;line_total:unknown};
function cents(value:unknown):number|null{
 if((typeof value!=="number"&&typeof value!=="string")||String(value).trim()==="")return null;
 const n=Number(value),c=Math.round(n*100);
 return Number.isFinite(n)&&Number.isSafeInteger(c)&&Math.abs(n*100-c)<0.0001?c:null;
}
/** Verify the exact cash receipt against the committed snapshot, never today's cart. */
export function verifyOpticalRecoveryReceiptTotals(order:Snapshot,lines:Line[],due:number,cash:number):boolean{
 const d=cents(due),received=cents(cash),subtotal=cents(order.subtotal),discount=cents(order.discount_amount??0);
 if(d===null||received===null||subtotal===null||discount===null||d<=0||received<d||discount<0||
  cents(order.total_amount)!==d||cents(order.grand_total)!==d||cents(order.paid_total)!==d||
  cents(order.cash_received)!==received||cents(order.change_amount)!==received-d||
  cents(order.gp_amount??0)!==0||cents(order.tax_total??0)!==0||subtotal-discount!==d||!lines.length)return false;
 let sum=0;
 for(const l of lines){
  const qty=Number(l.quantity),unit=cents(l.unit_price),total=cents(l.line_total);
  if(typeof l.name!=="string"||!l.name.trim()||!Number.isSafeInteger(qty)||qty<=0||unit===null||unit<0||total===null||total!==unit*qty)return false;
  sum+=total;
 }
 return Number.isSafeInteger(sum)&&sum===subtotal;
}
