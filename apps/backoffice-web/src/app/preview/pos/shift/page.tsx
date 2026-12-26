import { isPos118FeatureSession } from "@/lib/server/pos118-shift-features";
import { loadWindowsThermalProfile } from "@/lib/printing/windows-thermal-profile-service";
import { assertPosMenuPageAllowed } from "@/lib/server/pos-menu-policy-service";
import { requirePosSession } from "@/lib/pos-session-guard";
import { PosShiftHistoryModule } from "@/components/pos/pos-shift-history-module";
import { getCurrentLanguage } from "@/lib/i18n";
import { rwThermalPrintEnabled } from "@/lib/printing/routed-print-service";
import { rwThermalLayout } from "@/lib/printing/rw-thermal-layout";
import { getSupabaseServiceClient } from "@/lib/supabase-admin";
import { requirePosPagePermission } from "@/lib/pos-page-guard";
import { isAuthorizedRecyclingTenant } from "@/lib/server/recycling-pos-service";
import RecyclingShiftHistoryPageContent from "@/components/pos/recycling-shift-history-page-content";

export default async function PosShiftPage() {
  const posMenuScope = await requirePosSession();
  await assertPosMenuPageAllowed(posMenuScope.session.tenant_id, "/preview/pos/shift");
  await requirePosPagePermission("shift:join");

  // A Recycling entitlement owns this route, including stale ?mode=general URLs.
  // Do not mount the ordinary POS shift component or a second navigation shell.
  if (await isAuthorizedRecyclingTenant(posMenuScope.session.tenant_id)) {
    return <RecyclingShiftHistoryPageContent />;
  }

  // All other packages retain the original screen and its CSS/layout.
  const lang = await getCurrentLanguage();
  const { session } = posMenuScope;
  let rwWindowsLayout: ReturnType<typeof rwThermalLayout> | null = null;
  if (session.device_code && await rwThermalPrintEnabled({
    tenantId: session.tenant_id, branchId: session.branch_id, userId: session.user_id,
    branchRole: null, platformRole: "tenant_user"
  })) {
    const { data, error } = await getSupabaseServiceClient().from("printer_profiles")
      .select("metadata").eq("tenant_id", session.tenant_id).eq("branch_id", session.branch_id)
      .eq("enabled", true).eq("printer_role", "receipt").eq("paper_width_mm", 80)
      .eq("metadata->>target_runtime", "windows_native")
      .eq("metadata->>windows_device_code", session.device_code).maybeSingle();
    if (!error && data) {
      const metadata = data.metadata as Record<string, unknown> | null;
      rwWindowsLayout = rwThermalLayout(80, metadata?.windows_receipt_printable_mm, metadata?.windows_receipt_offset_mm);
    }
  }
  const profile=await loadWindowsThermalProfile(session,"report").catch(()=>null);
  if(isPos118FeatureSession(session)){
    if(profile&&(profile.coreWindows||rwWindowsLayout))return <PosShiftHistoryModule lang={lang} pos118ExpenseEnabled rwWindowsLayout={{width:profile.width,left:profile.left,paper:profile.paper}} windowsThermalProfile={profile} />;
    return <PosShiftHistoryModule lang={lang} pos118ExpenseEnabled rwWindowsLayout={rwWindowsLayout} />;
  }
  if(profile&&(profile.coreWindows||rwWindowsLayout))return <PosShiftHistoryModule lang={lang} rwWindowsLayout={{width:profile.width,left:profile.left,paper:profile.paper}} windowsThermalProfile={profile} />;
  if (!rwWindowsLayout) return <PosShiftHistoryModule lang={lang} />;
  return <PosShiftHistoryModule lang={lang} rwWindowsLayout={rwWindowsLayout} />;
}
