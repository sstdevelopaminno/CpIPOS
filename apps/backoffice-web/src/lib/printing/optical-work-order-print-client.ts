/** Optical original receipts use the existing printer queue.
 * Queue acknowledgement is not evidence of physical printing. Server ledger
 * identity provides idempotency across tabs and devices.
 */
import {wakeNativePrintAgent} from "@/lib/native-print-wake";
import {opticalPrintRuntimeHeaders} from "@/lib/printing/optical-runtime-printer-binding";
export async function requestOpticalWorkOrderPrint(workOrderId:string,paymentId?:string,copyRequestId?:string):Promise<{queued:number;alreadyPrinted:boolean}>{
 const suffix=paymentId?"?payment_id="+encodeURIComponent(paymentId):"";
 const controller=new AbortController(),timer=setTimeout(()=>controller.abort(),15000);
 try{
   const response=await fetch(`/api/pos/optical/work-orders/${encodeURIComponent(workOrderId)}/print${suffix}`,{
     method:"POST",credentials:"same-origin",signal:controller.signal,
     headers:{...opticalPrintRuntimeHeaders(),"X-Optical-Print-Request":copyRequestId??crypto.randomUUID(),...(copyRequestId?{"X-Optical-Print-Mode":"copy"}:{})}
   });
   const payload=await response.json().catch(()=>null) as {data?:{queued:number;alreadyPrinted?:boolean};error?:{message?:string}}|null;
   if(!response.ok||!payload?.data||!Number.isSafeInteger(payload.data.queued)||(payload.data.queued<0||(payload.data.queued===0&&payload.data.alreadyPrinted!==true)))
     throw new Error(payload?.error?.message??"ส่งพิมพ์ใบสั่งงานไม่สำเร็จ ตรวจสอบคิวและกระดาษก่อนพิมพ์ซ้ำ");
   if(payload.data.queued>0){
     wakeNativePrintAgent();
     if(typeof window!=="undefined")window.dispatchEvent(new Event("cpi-windows-print-agent-wake"));
   }
   return {queued:payload.data.queued,alreadyPrinted:payload.data.alreadyPrinted===true};
 }catch(error){
   if(controller.signal.aborted)throw Error("ยังยืนยันผลการพิมพ์ไม่ได้ กรุณาตรวจสอบคิวและกระดาษก่อน");
   throw error;
 }finally{clearTimeout(timer);}
}
