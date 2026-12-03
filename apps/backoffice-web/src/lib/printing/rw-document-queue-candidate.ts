import {reconcileRwReceipt,renderRwCommittedReceipt,type RwReceiptSnapshot} from "@/lib/printing/rw-committed-receipt";
import {createHash} from "node:crypto";
type Scope={tenantId:string;branchId:string};
type Route={id:string;tenantId:string;branchId:string;printerId:string;paper:58|80;copies:number;enabled:boolean;printableWidthMm?:number;offsetMm?:number};
const digest=(value:unknown)=>createHash("sha256").update(JSON.stringify(value)).digest("hex");
const fmt=(v:number)=>(v/100).toFixed(2);
/** Server-side candidate, no database or printer access. Routes and snapshot must be authorized by caller. */
export function planRwReceiptQueue(s:RwReceiptSnapshot,scope:Scope,routes:Route[],copyRequestId?:string){
 const q=reconcileRwReceipt(s,scope);
 if(copyRequestId!==undefined&&(!copyRequestId.trim()||copyRequestId.length>150))throw new Error("RW_COPY_REQUEST_INVALID");
 if(!routes.length||new Set(routes.map(r=>r.id)).size!==routes.length)throw new Error("RW_PRINT_ROUTE_INVALID");
 const text=["TEST RECEIPT / ไม่ใช่ใบกำกับภาษี",copyRequestId?"REPRINT / สำเนา":"ORIGINAL",s.storeName,s.branchName,s.orderNo,s.paidAtIso,...q.items.map(i=>`${i.name} | ${i.quantity} ${i.unit} | ${fmt(i.grossMinor)}`),
 "Subtotal "+fmt(s.fiscal.subtotalMinor),"Discount "+fmt(s.fiscal.discountMinor),"Net before VAT "+fmt(s.fiscal.netBeforeTaxMinor),q.vatLabel+" "+fmt(s.fiscal.vatMinor),"TOTAL "+fmt(s.paidMinor),"Cash "+fmt(q.cash),"Transfer "+fmt(q.transfer),"Received "+fmt(q.received),"Change "+fmt(q.change)].join("\n");
 return routes.flatMap(r=>{
  if(!r.enabled||r.tenantId!==scope.tenantId||r.branchId!==scope.branchId||!r.id.trim()||!r.printerId.trim()||![58,80].includes(r.paper)||!Number.isInteger(r.copies)||r.copies<1||r.copies>5)throw new Error("RW_PRINT_ROUTE_INVALID");
  const html=renderRwCommittedReceipt(s,scope,{paper:r.paper,reprint:copyRequestId!==undefined,printableWidthMm:r.printableWidthMm,offsetMm:r.offsetMm});
  return Array.from({length:r.copies},(_,i)=>({
   orderId:s.orderId,printerId:r.printerId,printerRole:"receipt" as const,
   idempotencyKey:"rw-receipt:"+digest([scope.tenantId,scope.branchId,s.orderId,r.id,r.printerId,i+1,copyRequestId===undefined?"original":"copy",copyRequestId??""]),
   payloadText:text,payloadJson:{order_id:s.orderId,order_no:s.orderNo,subtotal_minor:s.fiscal.subtotalMinor,discount_minor:s.fiscal.discountMinor,vat_minor:s.fiscal.vatMinor,total_minor:s.paidMinor},
   metadata:{request_source:"rw_candidate",payload_format:"receipt_html_v1",payload_html:html,paper_width_mm:r.paper,copy_number:i+1,copy_count:r.copies,synthetic:true}
  }));
 });
}
