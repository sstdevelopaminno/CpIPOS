import type {Viewport} from "next";
import {getCurrentLanguage} from "@/lib/i18n";
import {inventorySessionEnabled,isInventoryBranch} from "@/lib/retail-wholesale/inventory-session-policy";
import {RwInventoryMobileCount} from "@/components/pos-preview/rw-inventory-mobile-count";
export const dynamic="force-dynamic";
export const viewport:Viewport={width:"device-width",initialScale:1,viewportFit:"cover"};
export default async function InventoryCountPage({searchParams}:{searchParams:Promise<Record<string,string|string[]|undefined>>}){
 const q=await searchParams,th=(await getCurrentLanguage())==="th";
 if(!inventorySessionEnabled(process.env)||!isInventoryBranch(q.branch_id))return <main className="p-4"><h1 className="text-lg font-bold">{th?"ยังไม่เปิดใช้งานหน้าตรวจนับสำหรับสาขานี้":"Inventory count unavailable"}</h1><p>{th?"ตรวจสอบ QR และสิทธิ์การเปิดใช้งานกับเจ้าของร้าน":"Check the QR and branch availability with the owner."}</p></main>;
 return <RwInventoryMobileCount key={q.branch_id} branchId={q.branch_id} th={th}/>;
}
