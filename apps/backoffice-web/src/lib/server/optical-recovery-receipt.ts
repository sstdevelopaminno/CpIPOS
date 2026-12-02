import "server-only";
import type {AuthContext} from "@/lib/auth-context";
import type {Language} from "@/lib/i18n";
import type {PosSessionScope} from "@/lib/pos-session-guard";
import {getSupabaseServiceClient} from "@/lib/supabase-admin";
import {prepareRoutedSalesReceiptContext,queueRoutedSalesReceipt} from "@/lib/printing/routed-print-service";
import {verifyOpticalRecoveryReceiptTotals} from "@/lib/optical-recovery-receipt-totals";

/** Candidate: only the original cash recovery receipt; never accepts client receipt content. */
export async function queueVerifiedOpticalRecoveryReceipt(args:{scope:PosSessionScope;orderId:string;shiftId:string;requestId:string;due:number;cash:number;language:Language}){
 const {scope,orderId,shiftId,requestId,due,cash,language}=args;
 const tenantId=scope.session.tenant_id,branchId=scope.session.branch_id;
 const role=scope.session.role;
 if(role!=="owner"&&role!=="manager"&&role!=="staff")throw Error("optical_receipt_role_invalid");
 const auth:AuthContext={tenantId,branchId,userId:scope.session.user_id,branchRole:role,platformRole:"tenant_user"};
 const db=getSupabaseServiceClient();
 const [order,items,payments,queueDepth,prepared]=await Promise.all([
  db.from("orders").select("id,order_no,status,shift_id,pos_session_id,subtotal,total_amount,grand_total,discount_amount,gp_amount,tax_total,paid_total,cash_received,change_amount,payment_completed_at,payment_completed_by,notes,metadata")
   .eq("tenant_id",tenantId).eq("branch_id",branchId).eq("id",orderId).eq("shift_id",shiftId).maybeSingle(),
  db.from("order_items").select("name,quantity,unit_price,line_total,notes",{count:"exact"}).eq("tenant_id",tenantId).eq("branch_id",branchId).eq("order_id",orderId).limit(1000),
  db.from("payments").select("method,amount,status,request_group_id,pos_session_id,shift_id",{count:"exact"}).eq("tenant_id",tenantId).eq("branch_id",branchId).eq("order_id",orderId).limit(2),
  db.from("print_jobs").select("id",{count:"exact",head:true}).eq("tenant_id",tenantId).eq("branch_id",branchId).in("status",["pending","printing","retrying"]),
  prepareRoutedSalesReceiptContext({auth,session:scope.session,runtimeDeviceCode:scope.session.device_code,sellerName:scope.user.full_name??null,languageCode:language})
 ]);
 const row=order.data,lines=items.data??[],tender=payments.data?.[0];
 if(order.error||items.error||payments.error||queueDepth.error||!row||!tender||items.count!==lines.length||payments.count!==1||payments.data?.length!==1)
  throw Error("optical_receipt_snapshot_unavailable");
 if(row.status!=="completed"||row.metadata?.currency_code!=="LAK"||row.pos_session_id!==scope.session.id||
  row.payment_completed_by!==scope.session.user_id||!row.payment_completed_at||!Number.isFinite(Date.parse(row.payment_completed_at))||
  tender.method!=="cash"||tender.status!=="paid"||tender.request_group_id!=="optical-resume:"+requestId.toLowerCase()||
  tender.pos_session_id!==scope.session.id||tender.shift_id!==shiftId||Number(tender.amount)!==due||
  prepared.currencyCode!=="LAK")throw Error("optical_receipt_snapshot_mismatch");
 if(!verifyOpticalRecoveryReceiptTotals(row,lines,due,cash))throw Error("optical_receipt_amount_mismatch");
 if(queueDepth.count===null||queueDepth.count>=100)throw Error("optical_receipt_queue_unavailable");
 // Existing receipt router owns per-order/per-route idempotency and claim logic.
 // Its renderer has no GP or tax support on this path; validator rejects both.
 const jobs=await queueRoutedSalesReceipt({auth,runtimeDeviceCode:scope.session.device_code,
  order:{id:row.id,order_no:row.order_no,total_amount:due,discount_amount:Number(row.discount_amount??0),notes:row.notes,
   paid_at_iso:row.payment_completed_at,cash_received:Number(row.cash_received),change_amount:Number(row.change_amount),mode_label:"Optical"},
  items:lines.map(line=>({product_name:String(line.name),quantity:Number(line.quantity),unit_price:Number(line.unit_price),line_total:Number(line.line_total),note:line.notes})),
  paymentMethod:"cash",sellerName:scope.user.full_name??null,languageCode:language,preparedContext:prepared});
 if(!jobs.length||jobs.some(j=>j.status==="failed"))throw Error("optical_receipt_dispatch_unverified");
 return jobs.length;
}
