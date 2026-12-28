import {requirePosPagePermission} from "@/lib/pos-page-guard";
import {getCurrentLanguage} from "@/lib/i18n";
import {getCustomPosStockUiMode} from "@/lib/server/custom-stock-ui-policy";
import {mobileCountScopeAllowed} from "@/lib/retail-wholesale/mobile-count-policy";
import {inventorySessionEnabled,isInventoryBranch} from "@/lib/retail-wholesale/inventory-session-policy";
import {redirect} from "next/navigation";
import Link from "next/link";
export const dynamic="force-dynamic";
export default async function MobileCountPage({searchParams}:{searchParams:Promise<Record<string,string|string[]|undefined>>}){
 const q=await searchParams,branch=q.branch_id;
 if(inventorySessionEnabled(process.env)&&isInventoryBranch(branch))redirect("/rw-inventory/count?branch_id="+encodeURIComponent(branch));
 const scope=await requirePosPagePermission("inventory:view");
 const th=(await getCurrentLanguage())==="th";
 const mode=await getCustomPosStockUiMode(scope.session.tenant_id,{strictWrite:true});
 if(!mobileCountScopeAllowed({requestedBranch:branch,sessionBranch:scope.session.branch_id,role:scope.session.role,mode,enabled:process.env.RW_MOBILE_COUNT_ENABLED==="true"})){
  return <main className="mx-auto max-w-lg space-y-3 p-4"><h1 className="text-xl font-bold">{th?"ไม่สามารถเปิดหน้าตรวจนับได้":"Stock count unavailable"}</h1><p>{th?"ตรวจสอบสิทธิ์และเข้าสู่ระบบสาขาที่ตรงกับ QR ก่อนสแกนอีกครั้ง":"Check access and sign in to the branch on the QR before rescanning."}</p><Link href="/preview/pos/more" className="inline-flex min-h-11 items-center rounded-lg border px-4">{th?"กลับเมนู":"Back to menu"}</Link></main>;
 }
 redirect("/preview/pos/stock?view=mobile-count&branch_id="+encodeURIComponent(scope.session.branch_id));
}
