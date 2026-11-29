import { RecyclingFinanceDashboard } from "@/components/finance/recycling-finance-dashboard";
import { requireAccountantPage } from "@/lib/server/accountant-page-guard";
import { isAuthorizedRecyclingTenant } from "@/lib/server/recycling-pos-service";
import { FinanceSalesDashboard } from "@/components/finance/finance-sales-dashboard";
import { RwApFinanceWorkspace } from "@/components/finance/rw-ap-finance-workspace";
import { rwWarehouseUatAllowed } from "@/lib/retail-wholesale/warehouse-uat-policy";
import { getCustomPosStockUiMode } from "@/lib/server/custom-stock-ui-policy";
import { accountingBranches, accountingIdentity } from "@/lib/server/finance-accounting-workflow";

export const dynamic = "force-dynamic";

export default async function FinancePage() {
  const identity=await requireAccountantPage("main.finance");
  const recycling=await isAuthorizedRecyclingTenant(identity.tenantId);
  const rwUat=process.env.RW_AP_FINANCE_UAT_ENABLED==="true"&&process.env.RW_AP_UAT_ENABLED==="true"&&process.env.RW_PROCUREMENT_UAT_ENABLED==="true"&&process.env.FINANCE_ACCOUNTING_V2_ENABLED==="true"&&rwWarehouseUatAllowed(identity.tenantId,{VERCEL_ENV:process.env.VERCEL_ENV,RW_WAREHOUSE_UAT_ENABLED:process.env.RW_WAREHOUSE_UAT_ENABLED,RW_WAREHOUSE_UAT_TENANT_ID:process.env.RW_WAREHOUSE_UAT_TENANT_ID,RW_WAREHOUSE_UAT_TENANT_IDS:process.env.RW_WAREHOUSE_UAT_TENANT_IDS,NEXT_PUBLIC_SUPABASE_URL:process.env.NEXT_PUBLIC_SUPABASE_URL,RW_WAREHOUSE_UAT_PROJECT_REF:process.env.RW_WAREHOUSE_UAT_PROJECT_REF})&&await getCustomPosStockUiMode(identity.tenantId)==="retail_wholesale";
  const branches=rwUat?await accountingBranches(await accountingIdentity("finance.purchases_payables")):[];
  return (
    <section className="finance-office-workbench w-full min-w-0 text-slate-900">
      {recycling?<RecyclingFinanceDashboard actor="accountant"/>:<FinanceSalesDashboard actor="accountant" />}
      {rwUat&&<RwApFinanceWorkspace branches={branches.map(b=>({id:String(b.id),name:String(b.name)}))}/> }
    </section>
  );
}
