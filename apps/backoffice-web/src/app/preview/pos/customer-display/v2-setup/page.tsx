import { assertPosMenuPageAllowed } from "@/lib/server/pos-menu-policy-service";
import { requirePosSession } from "@/lib/pos-session-guard";
import { PosCustomerDisplayV2Setup } from "@/components/pos/pos-customer-display-v2-setup";
import { getCurrentLanguage } from "@/lib/i18n";
import { requirePosPagePermission } from "@/lib/pos-page-guard";

export default async function PosCustomerDisplayV2SetupPage() {
  const posMenuScope = await requirePosSession();
  await assertPosMenuPageAllowed(posMenuScope.session.tenant_id, "/preview/pos/customer-display/v2-setup");
  const scope = await requirePosPagePermission("customer_display:manage");
  const lang = await getCurrentLanguage();
  return <PosCustomerDisplayV2Setup lang={lang} terminal={{ tenantId:scope.session.tenant_id,branchId:scope.session.branch_id,id: scope.session.device_id ?? null, code: scope.session.device_code ?? null, branchName: scope.branch?.name ?? null }} />;
}
