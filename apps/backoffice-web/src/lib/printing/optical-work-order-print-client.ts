import {wakeNativePrintAgent} from "@/lib/native-print-wake";
/** Explicit print request, pinned to a committed payment when available.
 * Do not automatically retry an ambiguous spool outcome.
 */
export async function requestOpticalWorkOrderPrint(workOrderId:string,paymentId?:string):Promise<{queued:number}>{
 const storageKey="cpipos:optical-print:"+workOrderId+":"+(paymentId??"latest");
 const previous=sessionStorage.getItem(storageKey);
 if(previous)throw Error("มีคำสั่งพิมพ์ที่ยังไม่ยืนยันผล กรุณาตรวจคิวและกระดาษกับผู้จัดการก่อนสั่งพิมพ์ใหม่");
 const key=crypto.randomUUID();
 sessionStorage.setItem(storageKey,key);
 const controller=new AbortController(),timer=setTimeout(()=>controller.abort(),15000);
 try{
  const response=await fetch(`/api/pos/optical/work-orders/${encodeURIComponent(workOrderId)}/print${paymentId?"?payment_id="+encodeURIComponent(paymentId):""}`,{
    method:"POST",credentials:"same-origin",signal:controller.signal,
    headers:{"X-Optical-Print-Request":key}
  });
  const payload=await response.json().catch(()=>null) as {data?:{queued:number};error?:{message?:string}}|null;
  if(!response.ok||!payload?.data||!Number.isSafeInteger(payload.data.queued)||payload.data.queued<=0)throw Error(payload?.error?.message??"ส่งพิมพ์ใบสั่งงานไม่สำเร็จ");
  // Acknowledged enqueue is not physical print success. Keep original attempt;
  // explicit audited reprint/reconciliation is a different operation.
  wakeNativePrintAgent();
  return {queued:payload.data.queued};
 }catch{throw Error("ยังยืนยันผลพิมพ์ไม่ได้ ตรวจสอบคิวและกระดาษก่อน ห้ามส่งพิมพ์ซ้ำ");}
 finally{clearTimeout(timer);}
}
