/** Submit one original receipt per confirmed payment in this browser tab.
 * The server validates tenant, branch, payment and device scope. A queue ACK
 * does not establish physical paper delivery. Reprint is a separate authorized flow.
 */
export async function requestOpticalWorkOrderPrint(workOrderId:string,paymentId:string):Promise<{queued:number}>{
 const uuid=/^[0-9a-f]{8}(?:-[0-9a-f]{4}){3}-[0-9a-f]{12}$/i;
 if(!uuid.test(workOrderId)||!uuid.test(paymentId))throw Error("ต้องมีรายการรับเงินที่ยืนยันแล้วก่อนพิมพ์");
 const storageKey="cpipos:optical-print:"+workOrderId+":"+paymentId;
 if(sessionStorage.getItem(storageKey)!==null)
   throw Error("มีคำสั่งพิมพ์เดิมแล้ว กรุณาตรวจสอบคิวและกระดาษกับผู้จัดการก่อนพิมพ์ซ้ำ");
 const key=crypto.randomUUID();
 sessionStorage.setItem(storageKey,key);
 const controller=new AbortController(),timer=setTimeout(()=>controller.abort(),15000);
 let definitelyNotEnqueued=false;
 try{
   const response=await fetch(`/api/pos/optical/work-orders/${encodeURIComponent(workOrderId)}/print?payment_id=${encodeURIComponent(paymentId)}`,{
     method:"POST",credentials:"same-origin",signal:controller.signal,
     headers:{"X-Optical-Print-Request":key}
   });
   const payload=await response.json().catch(()=>null) as {
     data?:{queued:number};error?:{message?:string}
   }|null;
   if(!response.ok&&response.headers.get("X-Optical-Print-State")==="not-enqueued"){
     if(sessionStorage.getItem(storageKey)!==key)throw Error("print reservation changed");
     sessionStorage.removeItem(storageKey);
     definitelyNotEnqueued=true;
     throw Error(payload?.error?.message??"ยังไม่ได้สร้างงานพิมพ์ กรุณาตรวจสอบและลองใหม่");
   }
   if(!response.ok||!payload?.data||!Number.isSafeInteger(payload.data.queued)||payload.data.queued<=0)
     throw Error("print outcome unknown");
   // The existing Windows agent listens for an explicit wake after a durable queue ACK.
   if(typeof window!=="undefined")window.dispatchEvent(new Event("cpi-windows-print-agent-wake"));
   return {queued:payload.data.queued};
 }catch(error){
   if(definitelyNotEnqueued)throw error;
   throw Error("ยังยืนยันผลพิมพ์ไม่ได้ ตรวจสอบคิวและกระดาษก่อน ห้ามส่งพิมพ์ซ้ำ");
 }finally{clearTimeout(timer);}
}
