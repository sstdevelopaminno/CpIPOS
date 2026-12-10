import { readFileSync } from "node:fs";
import { beforeEach, describe, expect, it, vi } from "vitest";
vi.mock("@/lib/server/custom-stock-ui-policy",()=>({getCustomPosStockUiMode:vi.fn()}));
import { getCustomPosStockUiMode } from "@/lib/server/custom-stock-ui-policy";
import { checkRwNativeOfflineReplayHold } from "@/lib/server/rw-native-offline-replay-hold";
describe("RW identified native offline replay hold",()=>{
  beforeEach(()=>vi.resetAllMocks());
  it("leaves ordinary online payments and orders unchanged",async()=>{
    for(const key of [null,undefined,"normal-key"]) expect(await checkRwNativeOfflineReplayHold(key,"t","b")).toBeNull();
    expect(getCustomPosStockUiMode).not.toHaveBeenCalled();
  });
  it("blocks both identified replay steps in RW mode",async()=>{
    vi.mocked(getCustomPosStockUiMode).mockResolvedValue("retail_wholesale");
    for(const kind of ["order","payment"]) expect(await checkRwNativeOfflineReplayHold("windows-offline-"+kind+":WIN-1","t","b")).toMatchObject({status:409,code:"rw_offline_reconciliation_required"});
    expect(getCustomPosStockUiMode).toHaveBeenCalledWith("t",{strictWrite:true});
  });
  it("preserves non-RW replay",async()=>{
    vi.mocked(getCustomPosStockUiMode).mockResolvedValue("legacy");
    expect(await checkRwNativeOfflineReplayHold("windows-offline-payment:WIN-1","t","b")).toBeNull();
  });
  it("fails closed for missing scope or failed lookup",async()=>{
    expect(await checkRwNativeOfflineReplayHold("windows-offline-order:WIN-1","t",null)).toMatchObject({status:503});
    vi.mocked(getCustomPosStockUiMode).mockRejectedValue(new Error("unavailable"));
    expect(await checkRwNativeOfflineReplayHold("windows-offline-payment:WIN-1","t","b")).toMatchObject({status:503});
  });
  it("holds before creation and before payment replay or fallback",()=>{
    const orders=readFileSync(new URL("../../src/app/api/pos/orders/route.ts",import.meta.url),"utf8");
    const service=readFileSync(new URL("../../src/lib/services/pos-sales-service.ts",import.meta.url),"utf8").split("export async function executeCompletePosPaymentTransaction")[1];
    expect(orders.indexOf("const replayHold =")).toBeGreaterThan(0);
    expect(orders.indexOf("const replayHold =")).toBeLessThan(orders.indexOf('supabase.rpc("create_pos_order_tx"'));
    expect(service.indexOf("const replayHold =")).toBeGreaterThan(0);
    expect(service.indexOf("const replayHold =")).toBeLessThan(service.indexOf("POS_FORCE_DIRECT_PAYMENT_COMPLETE"));
    expect(service.indexOf("const replayHold =")).toBeLessThan(service.indexOf("resolveCompletedPaymentReplay"));
  });
});
