import QRCode from "qrcode";
import Image from "next/image";
import {mobileCountUrl} from "@/lib/retail-wholesale/mobile-count-policy";
import {inventorySessionEnabled} from "@/lib/retail-wholesale/inventory-session-policy";
export async function RwMobileCountQr({branchId,branchName,th}:{branchId:string;branchName:string;th:boolean}){
 const standalone=inventorySessionEnabled(process.env);
 const url=standalone?"https://pos.cuttingpointinnovation.com/rw-inventory/count?branch_id="+encodeURIComponent(branchId):mobileCountUrl(branchId);
 const image=await QRCode.toDataURL(url,{width:240,margin:4,errorCorrectionLevel:"M"});
 return <details className="relative rounded-xl border border-blue-300 bg-white">
  <summary className="flex min-h-10 cursor-pointer items-center px-4 text-sm font-bold text-blue-800">{th?"QR ตรวจนับสต๊อก":"Mobile stock count QR"}</summary>
  <div className="absolute right-0 top-full z-50 mt-2 w-64 max-w-[90vw] space-y-2 rounded-xl border bg-white p-3 shadow-xl">
   <p className="text-center text-sm font-bold text-slate-900">{branchName}</p>
   <Image src={image} width={240} height={240} unoptimized alt={th?"QR เปิดหน้าตรวจนับประจำสาขา":"Branch stock count QR"}/>
   <p className="text-xs text-slate-600">{standalone?(th?"สแกนแล้วใส่รหัสพนักงานและ PIN ของสาขานี้ QR ไม่ใช่รหัสผ่าน":"Scan, then sign in with this branch’s employee code and PIN. QR is not a credential."):(th?"เข้าสู่ระบบด้วยบัญชีของสาขานี้ก่อน หากเพิ่งเข้าสู่ระบบให้สแกน QR อีกครั้ง QR ไม่ใช่รหัสผ่าน":"Sign in to this branch first. Rescan after signing in. The QR is not a credential.")}</p>
   <a className="block rounded-lg bg-blue-700 p-2 text-center text-sm font-bold text-white" href={url} target="_blank" rel="noopener noreferrer">{th?"เปิดหน้าตรวจนับ":"Open stock count"}</a>
  </div>
 </details>;
}
