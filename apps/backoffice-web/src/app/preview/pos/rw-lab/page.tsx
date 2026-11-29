import {notFound} from "next/navigation";
import {requirePosPagePermission} from "@/lib/pos-page-guard";
import {assertPosMenuPageAllowed} from "@/lib/server/pos-menu-policy-service";
import {getCustomPosStockUiMode} from "@/lib/server/custom-stock-ui-policy";
import {rwSalesPreviewAllowed} from "@/lib/retail-wholesale/sales-preview-policy";
import {RwSalesPreview} from "@/components/pos/rw-sales-preview";
import {RwCanonicalReadiness} from "@/components/pos/rw-canonical-readiness";
export const dynamic="force-dynamic";
// Deliberately separate URL. NEVER replace the canonical POS entry.
export default async function RwLabPage(){
 const scope=await requirePosPagePermission("sale:create","/login/store",true);
 await assertPosMenuPageAllowed(scope.session.tenant_id,"/preview/pos",true);
 if(!rwSalesPreviewAllowed(scope.session.tenant_id,{RW_SALES_UI_UAT_ENABLED:process.env.RW_SALES_UI_UAT_ENABLED,VERCEL_ENV:process.env.VERCEL_ENV,RW_WAREHOUSE_UAT_ENABLED:process.env.RW_WAREHOUSE_UAT_ENABLED,RW_WAREHOUSE_UAT_TENANT_ID:process.env.RW_WAREHOUSE_UAT_TENANT_ID,RW_WAREHOUSE_UAT_TENANT_IDS:process.env.RW_WAREHOUSE_UAT_TENANT_IDS,NEXT_PUBLIC_SUPABASE_URL:process.env.NEXT_PUBLIC_SUPABASE_URL,RW_WAREHOUSE_UAT_PROJECT_REF:process.env.RW_WAREHOUSE_UAT_PROJECT_REF})||
 !["owner","manager"].includes(String(scope.session.role))||
 await getCustomPosStockUiMode(scope.session.tenant_id)!=="retail_wholesale")notFound();
 return <div className="h-full overflow-auto"><RwCanonicalReadiness/><RwSalesPreview/></div>;
}
