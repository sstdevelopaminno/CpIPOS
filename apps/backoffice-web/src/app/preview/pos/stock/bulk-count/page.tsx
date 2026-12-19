import Link from "next/link";
import {notFound} from "next/navigation";
import {requirePosPagePermission} from "@/lib/pos-page-guard";
import {getCustomPosStockUiMode} from "@/lib/server/custom-stock-ui-policy";
import {bulkStockConfig,bulkStockScopeAllowed} from "@/lib/retail-wholesale/bulk-stock-count";
import {BulkStockCountClient} from "./bulk-stock-count-client";

export const dynamic="force-dynamic";
export default async function BulkStockCountPage(){
  const scope=await requirePosPagePermission("inventory:view");
  const config=bulkStockConfig(process.env);
  const s=scope.session;
  if(!config || !bulkStockScopeAllowed(config,{tenantId:s.tenant_id,branchId:s.branch_id,userId:s.user_id,branchRole:s.role}) ||
    await getCustomPosStockUiMode(s.tenant_id,{strictWrite:true})!=="retail_wholesale") notFound();
  return <main className="mx-auto max-w-5xl space-y-5 p-4">
    <Link href="/preview/pos/stock" className="text-sm text-blue-700 hover:underline">กลับจัดการสินค้าและสต๊อก</Link>
    <h1 className="text-xl font-bold">ปรับสต๊อกหลายรายการจากการตรวจนับ (+100)</h1>
    <BulkStockCountClient/>
  </main>;
}
