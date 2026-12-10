import { beforeEach, describe, expect, it, vi } from "vitest";

const m = vi.hoisted(() => ({
  scope: vi.fn(), auth: vi.fn(), policy: vi.fn(), mode: vi.fn(), from: vi.fn(),
  tx: vi.fn(), audit: vi.fn(), after: vi.fn(), receipt: vi.fn(), drawer: vi.fn(),
  preflight: vi.fn(), invalidate: vi.fn(), invalidateSales: vi.fn(), deadLetter: vi.fn()
}));
vi.mock("next/server", async importOriginal => ({ ...await importOriginal<typeof import("next/server")>(), after: m.after }));
vi.mock("@/lib/pos-session-guard", () => ({ requirePosSession: m.scope, requirePermission: vi.fn() }));
vi.mock("@/lib/pos-api-auth", () => ({ getPosApiAuthContext: m.auth }));
vi.mock("@/lib/pos-device-status", () => ({ loadPosRuntimeDevicePolicyForSession: m.policy, getDevicePolicyBlockMessage: vi.fn() }));
vi.mock("@/lib/server/rw-legacy-write-fence", () => ({ checkRwLegacyWriteFence: vi.fn().mockResolvedValue(null) }));
vi.mock("@/lib/server/custom-stock-ui-policy", () => ({ getCustomPosStockUiMode: m.mode }));
vi.mock("@/lib/i18n", () => ({ getCurrentLanguage: vi.fn().mockResolvedValue("th") }));
vi.mock("@/lib/supabase-admin", () => ({ getSupabaseServiceClient: () => ({ from: m.from }) }));
vi.mock("@/lib/services/pos-sales-service", () => ({ executeCompletePosPaymentTransaction: m.tx }));
vi.mock("@/lib/audit-log", () => ({ appendAuditLog: m.audit }));
vi.mock("@/lib/pos-cache-invalidation", () => ({ invalidatePosScopeRuntimeCaches: m.invalidate }));
vi.mock("@/lib/services/pos-sales-list-service", () => ({ invalidatePosSalesListCacheForScope: m.invalidateSales }));
vi.mock("@/lib/pos-resilience", () => ({ appendPosDeadLetter: m.deadLetter, POS_GUARDS: { printQueueHardLimit: 100 } }));
vi.mock("@/lib/printing/cash-drawer-controller-service", () => ({ openCashDrawerController: m.drawer }));
vi.mock("@/lib/printing/routed-print-service", () => ({ prepareRoutedSalesReceiptContext: m.preflight, queueRoutedSalesReceipt: m.receipt }));
vi.mock("@/lib/billing-document-policy", () => ({ filterBillingDocumentItems: vi.fn() }));

describe("protected RW payment replay route — no post-transaction side effects", () => {
  beforeEach(() => {
    vi.clearAllMocks();
    m.scope.mockResolvedValue({ session: { tenant_id:"t", branch_id:"b", id:"session", device_code:"device" }, user:{full_name:"Fixture"} });
    m.auth.mockResolvedValue({ tenantId:"t", branchId:"b", userId:"actor", branchRole:"staff", platformRole:"tenant_user" });
    m.policy.mockResolvedValue({ block_sales:false });
    m.mode.mockReset().mockResolvedValue("retail_wholesale");
  });

  it.each([
    ["cash", true, false, 409, "rw_payment_reconciliation_required"],
    ["bank_transfer", true, false, 409, "rw_payment_reconciliation_required"],
    ["cash", undefined, false, 409, "rw_payment_reconciliation_required"],
    ["cash", true, true, 503, "rw_offline_scope_unavailable"]
  ] as const)("holds %s duplicate=%s degraded=%s", async (method, duplicate, degraded, status, code) => {
    if (degraded) m.mode.mockRejectedValueOnce(new Error("fixture unavailable"));
    const eq = vi.fn();
    const lookup = { eq, maybeSingle: vi.fn().mockResolvedValue({ data:{ id:"order", order_type:"takeaway", table_id:"table", external_order_code:null }, error:null }) };
    eq.mockReturnValue(lookup);
    m.from.mockReset().mockImplementationOnce(() => ({ select: vi.fn().mockReturnValue(lookup) })).mockImplementation(() => { throw new Error("Unexpected post-RPC database access"); });
    m.tx.mockResolvedValueOnce({ ok:true, data:{ status:"completed", duplicate_request:duplicate, total_paid:100, payment_group_id:"original" } });
    const { POST } = await import("@/app/api/pos/payments/route");
    const response = await POST(new Request("http://localhost/api/pos/payments", {
      method:"POST", headers:{"content-type":"application/json","x-idempotency-key":"ordinary-retry"},
      body:JSON.stringify({order_id:"order",payment_lines:[{method,amount:100}],cash_received:method==="cash"?150:0,skip_transfer_verification:method==="bank_transfer"})
    }));
    expect(response.status).toBe(status);
    expect((await response.json()).error.code).toBe(code);
    expect(m.tx).toHaveBeenCalledTimes(1);
    expect(eq).toHaveBeenCalledWith("tenant_id","t");
    expect(eq).toHaveBeenCalledWith("branch_id","b");
    expect(m.from).toHaveBeenCalledTimes(1);
    expect(m.from).toHaveBeenCalledWith("orders");
    for(const effect of [m.audit,m.after,m.receipt,m.drawer,m.preflight,m.invalidate,m.invalidateSales,m.deadLetter]) expect(effect).not.toHaveBeenCalled();
  });
});
