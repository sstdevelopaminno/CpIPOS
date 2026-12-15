import type { Metadata } from "next";
import { redirect } from "next/navigation";
import { PosGuardError, requirePosSession } from "@/lib/pos-session-guard";
import { loadPosRuntimeDevicePolicyForSession } from "@/lib/pos-device-status";
import { getCustomPosStockUiMode } from "@/lib/server/custom-stock-ui-policy";
import { PosDeviceHeartbeatSender } from "@/components/pos/pos-device-heartbeat-sender";
import { PosSubscriptionLifecycleGuard } from "@/components/pos-preview/pos-subscription-lifecycle-guard";
import { loadPosSubscriptionLifecycleGuard } from "@/lib/services/pos-subscription-lifecycle-guard-service";
import PosStockPage from "@/app/preview/pos/stock/page";

export const metadata: Metadata = {
  title: "CpiPOS Stock",
  description: "CpiPOS inventory and stock management",
  manifest: "/mobile/stock/app-manifest",
  appleWebApp: { capable: true, title: "CpiPOS Stock", statusBarStyle: "default" },
};

export const dynamic = "force-dynamic";

export default async function PhoneStockPage() {
  const scope = await requirePosSession().catch((error: unknown) => {
    if (error instanceof PosGuardError && error.status === 401) {
      redirect("/login/store?from=pos-session&stock=mobile");
    }
    if (error instanceof PosGuardError && error.status === 403) return null;
    throw error;
  });
  if (!scope || !scope.session.branch_id || !["owner","manager"].includes(String(scope.session.role)) ||
      process.env.RW_MOBILE_COUNT_ENABLED !== "true" ||
      await getCustomPosStockUiMode(scope.session.tenant_id) !== "retail_wholesale") {
    return <main className="p-6" role="alert">บัญชีหรือสาขานี้ไม่มีสิทธิ์จัดการสต๊อกมือถือ</main>;
  }
  const policy = await loadPosRuntimeDevicePolicyForSession(scope.session);
  if (policy.block_sales) return <main className="p-6" role="alert">อุปกรณ์นี้ถูกระงับการใช้งาน</main>;
  const lifecycle = await loadPosSubscriptionLifecycleGuard(scope.session.tenant_id);
  // Use the same menu, inventory permission, package and release checks as the POS.
  // Never accept a branch, tenant or role from an incoming link.
  const searchParams = Promise.resolve({view:"phone-stock",branch_id:scope.session.branch_id});
  return <div className="fixed inset-0 overflow-y-auto overscroll-contain bg-slate-50 text-slate-900">
    <PosDeviceHeartbeatSender/>
    <PosSubscriptionLifecycleGuard initial={lifecycle}/>
    <PosStockPage searchParams={searchParams}/>
  </div>;
}
