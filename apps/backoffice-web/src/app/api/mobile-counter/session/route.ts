import { NextResponse } from "next/server";
import { requireMobileCounterSession } from "@/lib/server/mobile-counter-pilot-guard";
import { PosGuardError } from "@/lib/pos-session-guard";
import { FeatureGateError } from "@/lib/feature-gate";
import { mobileCounterShiftOwned } from "@/lib/mobile-counter-shift-identity";
import { getPrimarySupabaseServiceClient } from "@/lib/supabase-admin";

import {mobileCounterTransactionEnabled} from "@/lib/retail-wholesale/mobile-transaction-contract";

export const dynamic = "force-dynamic";
function reply(data: unknown, status = 200) {
  return NextResponse.json(data, { status, headers: { "Cache-Control": "private, no-store" } });
}
export async function GET(request: Request) {
  try {
    if (!process.env.MOBILE_COUNTER_LOGIN_ORIGIN ||
        new URL(request.url).origin !== process.env.MOBILE_COUNTER_LOGIN_ORIGIN.trim()) {
      return reply({error:{code:"mobile_counter_denied"}},403);
    }
    const { scope, shiftId } = await requireMobileCounterSession();
    const s = scope.session;
    let shiftOpen = false;
    if (shiftId) {
      const result = await getPrimarySupabaseServiceClient().from("shifts").select("id,status,device_code,opened_by,metadata")
        .eq("id",shiftId).eq("tenant_id",s.tenant_id).eq("branch_id",s.branch_id)
        .eq("device_code",s.device_code!).maybeSingle();
      if (result.error || !result.data || !mobileCounterShiftOwned(result.data,s)) return reply({error:{code:"mobile_counter_shift_mismatch"}},409);
      shiftOpen = result.data.status === "open";
    }
    const transactionEnabled=mobileCounterTransactionEnabled(process.env);
    const checkoutEnabled=shiftOpen&&transactionEnabled;
    return reply({data:{device_code:s.device_code,branch_code:scope.branch?.code ?? null,
      shift_open:shiftOpen,shift_enabled:process.env.MOBILE_COUNTER_SHIFT_ENABLED === "true",
      empty_shift_close_enabled:process.env.MOBILE_COUNTER_SHIFT_ENABLED === "true" &&
        process.env.MOBILE_COUNTER_EMPTY_SHIFT_CLOSE_ENABLED === "true" &&
        process.env.MOBILE_COUNTER_CHECKOUT_ENABLED !== "true",checkout_enabled:checkoutEnabled,transaction_shift_id:checkoutEnabled?shiftId:null,close_recovery_enabled:transactionEnabled}});
  } catch (error) {
    if (error instanceof PosGuardError || error instanceof FeatureGateError) return reply({error:{code:error.code}},error.status);
    return reply({error:{code:"mobile_counter_unavailable"}},503);
  }
}
