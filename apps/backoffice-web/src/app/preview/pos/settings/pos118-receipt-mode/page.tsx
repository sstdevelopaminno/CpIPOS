import { notFound } from "next/navigation";
import { requirePosSession,requirePermission } from "@/lib/pos-session-guard";
import { isPos118FeatureSession } from "@/lib/server/pos118-shift-features";
import { assertPosMenuPageAllowed,isPosManagementMenuAllowed } from "@/lib/server/pos-menu-policy-service";
import { Pos118ReceiptModePanel } from "@/components/pos-preview/pos118-receipt-mode-panel";

export default async function Page(){
  const scope=await requirePosSession();
  if(!isPos118FeatureSession(scope.session)||!["owner","manager"].includes(scope.session.role))notFound();
  requirePermission(scope,"settings:view");
  await assertPosMenuPageAllowed(scope.session.tenant_id,"/preview/pos/settings/pos118-receipt-mode");
  if(!await isPosManagementMenuAllowed(scope.session.tenant_id,"settings.printers"))notFound();
  return <Pos118ReceiptModePanel/>;
}
