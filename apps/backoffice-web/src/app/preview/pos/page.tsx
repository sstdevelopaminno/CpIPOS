import { Suspense } from "react";
import { assertPosMenuPageAllowed } from "@/lib/server/pos-menu-policy-service";
import { PosSalesPageDenied } from "@/lib/pos-sales-page-denial";
import { PosSalesAccessNotice } from "@/components/pos/pos-sales-access-notice";
import { PosCustomerDisplayV2PaymentObserver } from "@/components/pos/pos-customer-display-v2-payment-observer";
import { PosCustomerDisplayV2Publisher } from "@/components/pos/pos-customer-display-v2-publisher";
import { PosDineInCommitResetBoundary } from "@/components/pos/pos-dine-in-commit-reset-boundary";
import { PosGeneralSaleRuntime } from "@/components/pos/pos-general-sale-runtime";
import { PosGeneralSaleTableController } from "@/components/pos/pos-general-sale-table-controller";
import { PosEntryGate } from "@/components/pos/pos-entry-gate";
import { RecyclingSalesContent } from "@/components/pos/recycling-sales-content";
import { getCurrentLanguage } from "@/lib/i18n";
import { requirePosPagePermission } from "@/lib/pos-page-guard";
import { isAuthorizedRecyclingTenant } from "@/lib/server/recycling-pos-service";
import { authorizeLiveRwCheckoutRead,liveRwCheckoutEnabled,rwLiveScopeKey,readRwExclusiveEnrollment } from "@/lib/server/rw-live-checkout";
import { RwLiveQuotePanel } from "@/components/pos/rw-live-quote-panel";
import {chooseRwWorkspace,rwExclusiveRouteReleaseAllowed,rwExclusiveCashAllowed} from "@/lib/retail-wholesale/live-reconciliation";
import type {PosSessionScope} from "@/lib/pos-session-guard";
import {isPos118TakeawayTarget,loadPos118TakeawayCashier,pos118ExclusiveTakeawayCandidateEnabled} from "@/lib/pos118/takeaway-cashier-server";
import {Pos118TakeawayCheckout} from "@/components/pos-preview/pos118-takeaway-checkout";

async function OptionalRwPanel({scope}:{scope:PosSessionScope}){
 try{await authorizeLiveRwCheckoutRead(scope);}catch{return null;}
 // Explicitly dormant until exclusive RW routing and activation review.
 return <RwLiveQuotePanel key={rwLiveScopeKey(scope.session)} scopeKey={rwLiveScopeKey(scope.session)} cashEnabled={false}/>;
}

export const dynamic = "force-dynamic";

export default async function PosPreviewPage() {
  // Guard once, then use the verified scope; never render a cashier on denial.
  const posMenuScope = await (async () => {
    try {
      const scope = await requirePosPagePermission("sale:create", "/login/store", true);
      await assertPosMenuPageAllowed(scope.session.tenant_id, "/preview/pos", true);
      return scope;
    } catch (error) {
      if (error instanceof PosSalesPageDenied) return error;
      throw error;
    }
  })();
  if (posMenuScope instanceof PosSalesPageDenied) {
    return <PosSalesAccessNotice reason={posMenuScope.reason} lang={await getCurrentLanguage()} />;
  }

  // Owner-approved HUA 002 / POS-118-only source candidate. Do not enable
  // until the direct legacy API fence, full table/refund/shift integration and
  // cross-package/native/physical UAT pass. Other sessions are unchanged.
  if (pos118ExclusiveTakeawayCandidateEnabled() && isPos118TakeawayTarget(posMenuScope)) {
    try {
      const cashier=await loadPos118TakeawayCashier(posMenuScope);
      return <main className="h-full min-h-0 w-full"><Pos118TakeawayCheckout key={cashier.recoveryKey} {...cashier}/></main>;
    } catch {
      return <main role="alert">ไม่สามารถยืนยันสิทธิ์หรือโหลดแคชเชียร์ POS-118 ได้ กรุณาติดต่อผู้จัดการ</main>;
    }
  }

  // Recycling is the selected IT CUSTOM selling workspace, rendered at the
  // original /preview/pos entry without routing away from the POS shell.
  // Other tenants retain ALL original React POS controllers below unchanged.
  if (await isAuthorizedRecyclingTenant(posMenuScope.session.tenant_id)) {
    return <RecyclingSalesContent
      tenantId={posMenuScope.session.tenant_id}
      branchId={posMenuScope.session.branch_id}
      deviceCode={posMenuScope.session.device_code ?? null}
      operatorUserId={posMenuScope.session.user_id}/>;
  }

  const lang = await getCurrentLanguage();
  // Only explicitly opted-in, authorized RW branches see the dormant RW cart and quote panel.
  // No change to the existing cashier/cart/payment controllers or other modes.
  const rwRead = liveRwCheckoutEnabled() && (posMenuScope.session.role === "owner" || posMenuScope.session.role === "manager")
    ? true : false;
  // Dormant exclusive routing: never mount legacy checkout controllers alongside
  // the exclusive RW workspace. Current read-only overlay remains unchanged.
  if(rwExclusiveRouteReleaseAllowed()){
    // Explicit readiness enrollment is not activation approval. Keep the
    // source gate false until direct legacy API/native fences are reviewed.
    let enrolled:boolean;
    try{enrolled=await readRwExclusiveEnrollment(posMenuScope);}catch{return <main role="alert">RW routing unavailable — checkout blocked</main>;}
    if(enrolled){
      let authorized=false;
      try{await authorizeLiveRwCheckoutRead(posMenuScope);authorized=true;}catch{authorized=false;}
      const route=chooseRwWorkspace({exclusive:true,enrolled,authorized,cashWriter:rwExclusiveCashAllowed()});
      if(route==="denied")return <main role="alert">RW checkout access denied — no legacy fallback</main>;
      return <main className="h-full min-h-0 w-full"><RwLiveQuotePanel key={rwLiveScopeKey(posMenuScope.session)} scopeKey={rwLiveScopeKey(posMenuScope.session)} cashEnabled={route==="rw_cash"} exclusive/></main>;
    }
  }
  return (
    <main className="h-full min-h-0 w-full">
      {rwRead && <Suspense fallback={null}><OptionalRwPanel scope={posMenuScope}/></Suspense>}
      <PosCustomerDisplayV2Publisher />
      <PosCustomerDisplayV2PaymentObserver />
      <PosDineInCommitResetBoundary lang={lang} />
      <PosGeneralSaleTableController lang={lang} />
      <PosGeneralSaleRuntime />
      <PosEntryGate lang={lang} initialScope={{ tenantId: posMenuScope.session.tenant_id, branchId: posMenuScope.session.branch_id }} />
    </main>
  );
}
