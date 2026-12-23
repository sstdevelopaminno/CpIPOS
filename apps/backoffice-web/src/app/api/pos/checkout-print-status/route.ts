import { fail, ok } from "@/lib/http";
import { requirePosSession } from "@/lib/pos-session-guard";
import { getSupabaseServiceClient } from "@/lib/supabase-admin";
import { getPos118ProfilePrintStatus, isPos118PrintScope, POS118_MAX_JOBS, POS118_PRINT_PROFILE_IDS, POS118_DEVICE_ID, POS118_UUID } from "@/lib/printing/pos118-checkout-print-status";

export const dynamic = "force-dynamic";

export async function GET(req: Request) {
  try {
    const { session } = await requirePosSession();
    // Never accept tenant, branch, runtime or profile from the request.
    if (!isPos118PrintScope(session) || session.device_id !== POS118_DEVICE_ID) return fail("checkout_print_status_unavailable", "Print status is not available for this POS.", 403);
    const params = new URL(req.url).searchParams;
    const orderId = params.get("order_id") ?? "";
    const document = params.get("document");
    const ids = params.getAll("job_id");
    if (!POS118_UUID.test(orderId) || (document !== "receipt" && document !== "notice") ||
      (document === "receipt" && ids.length !== 0) ||
      (document === "notice" && (ids.length === 0 || ids.length > POS118_MAX_JOBS || new Set(ids).size !== ids.length || ids.some(id => !POS118_UUID.test(id))))) {
      return fail("checkout_print_status_invalid", "Invalid print-status request.", 422);
    }
    const client = getSupabaseServiceClient();
    let query = client.from("print_jobs")
      .select("id,status,printer_id,copy_count:metadata->>copy_count")
      .eq("tenant_id", session.tenant_id)
      .eq("branch_id", session.branch_id)
      .eq("order_id", orderId)
      .in("printer_id", [...POS118_PRINT_PROFILE_IDS])
      .eq("printer_role", "receipt")
      .eq("connection_type", "BLUETOOTH_BRIDGE")
      .eq("metadata->>routing_runtime_device_code", session.device_code!)
      .in("metadata->>request_source", document === "receipt" ? ["pos_payment"] : ["pos_payment_notice","pos118_verified_payment_notice"]);
    if (document === "notice") query = query.in("id", ids);
    const { data, error } = await query.limit(POS118_MAX_JOBS + 1);
    if (error) return fail("checkout_print_status_unavailable", "Unable to check print queue.", 503);
    const jobs = data ?? [];
    const status = jobs.length > POS118_MAX_JOBS ? "unknown" : getPos118ProfilePrintStatus(jobs, document === "notice" ? ids : null);
    const response = ok({ status });
    response.headers.set("Cache-Control", "private, no-store");
    return response;
  } catch {
    return fail("checkout_print_status_unavailable", "Unable to check print queue.", 401);
  }
}
