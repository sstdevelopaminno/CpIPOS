import { fail, ok } from "@/lib/http";
import { requirePosSession } from "@/lib/pos-session-guard";
import { getSupabaseServiceClient } from "@/lib/supabase-admin";
import { getPos118DrawerCommandStatus, getPos118KitchenPrintStatus, getPos118ProfilePrintStatus, isPos118PrintScope, POS118_MAX_JOBS, POS118_PRINT_PROFILE_IDS, POS118_DEVICE_ID, POS118_UUID } from "@/lib/printing/pos118-checkout-print-status";

export const dynamic = "force-dynamic";

export async function GET(req: Request) {
  try {
    const { session } = await requirePosSession();
    // Never accept tenant, branch, runtime or profile from the request.
    if (!isPos118PrintScope(session) || session.device_id !== POS118_DEVICE_ID) return fail("checkout_print_status_unavailable", "Print status is not available for this POS.", 403);
    const params = new URL(req.url).searchParams;
    const orderId = params.get("order_id") ?? "";
    const document = params.get("document");
    // Manual command observation is separately scoped to the returned event ID.
    // No event record, order detail, payload or physical status is disclosed.
    if (document === "drawer") {
      const eventId = params.get("event_id") ?? "";
      if (!POS118_UUID.test(eventId) || params.has("order_id") || params.has("job_id") || params.has("include_drawer")) {
        return fail("checkout_print_status_invalid", "Invalid drawer-status request.", 422);
      }
      const manualQuery = getSupabaseServiceClient().from("cash_drawer_events")
        .select("command_status")
        .eq("id", eventId)
        .eq("tenant_id", session.tenant_id)
        .eq("branch_id", session.branch_id)
        .eq("session_id", session.id)
        .eq("user_id", session.user_id)
        .eq("pos_device_id", POS118_DEVICE_ID)
        .eq("trigger_source", "manual")
        .in("printer_profile_id", [...POS118_PRINT_PROFILE_IDS]);
      // Manual commands can be authorized before a shift starts; match SQL NULL explicitly.
      const { data, error } = await (session.shift_id
        ? manualQuery.eq("shift_id", session.shift_id)
        : manualQuery.is("shift_id", null)).limit(2);
      if (error) return fail("checkout_print_status_unavailable", "Unable to check drawer command.", 503);
      const response = ok({ status: getPos118DrawerCommandStatus(data ?? []) });
      response.headers.set("Cache-Control", "private, no-store");
      return response;
    }
    const ids = params.getAll("job_id");
    const includeDrawer = params.get("include_drawer") === "1";
    // Read-only observation of recorded tickets of this order, not a request
    // to dispatch, recover or reprint a kitchen round.
    if (document === "kitchen") {
      if (!POS118_UUID.test(orderId) || ids.length || params.has("include_drawer") || params.has("event_id") || !session.shift_id) {
        return fail("checkout_print_status_invalid", "Invalid kitchen-status request.", 422);
      }
      const client = getSupabaseServiceClient();
      const scoped = { tenantId: session.tenant_id, branchId: session.branch_id };
      const { data: order, error: orderError } = await client.from("orders")
        .select("id").eq("tenant_id", scoped.tenantId).eq("branch_id", scoped.branchId)
        .eq("shift_id", session.shift_id).eq("order_type", "dine_in").eq("id", orderId).maybeSingle();
      if (orderError) return fail("checkout_print_status_unavailable", "Unable to check kitchen order.", 503);
      if (!order) return fail("checkout_print_status_unavailable", "Kitchen order not found in this shift.", 403);
      const [tickets, kitchenJobs] = await Promise.all([
        client.from("kitchen_tickets").select("id")
          .eq("tenant_id", scoped.tenantId).eq("branch_id", scoped.branchId).eq("order_id", orderId)
          .limit(POS118_MAX_JOBS + 1),
        client.from("print_jobs").select("id,status,printer_id,kitchen_ticket_id,copy_count:metadata->>copy_count")
          .eq("tenant_id", scoped.tenantId).eq("branch_id", scoped.branchId).eq("order_id", orderId)
          .in("printer_id", [...POS118_PRINT_PROFILE_IDS]).eq("printer_role", "kitchen")
          .eq("connection_type", "BLUETOOTH_BRIDGE")
          .eq("metadata->>routing_runtime_device_code", session.device_code!)
          .eq("metadata->>request_source", "kitchen_ticket_dispatch")
          .limit(POS118_MAX_JOBS * POS118_MAX_JOBS + 1)
      ]);
      if (tickets.error || kitchenJobs.error) return fail("checkout_print_status_unavailable", "Unable to check kitchen queue.", 503);
      const status = getPos118KitchenPrintStatus((tickets.data ?? []).map(ticket => ticket.id), kitchenJobs.data ?? []);
      const response = ok({ status });
      response.headers.set("Cache-Control", "private, no-store");
      return response;
    }
    if (!POS118_UUID.test(orderId) || (document !== "receipt" && document !== "notice") ||
      (document === "receipt" && ids.length !== 0) || (includeDrawer && document !== "receipt") ||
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
      .eq("metadata->>request_source", document === "receipt" ? "pos_payment" : "pos_payment_notice");
    if (document === "notice") query = query.in("id", ids);
    const { data, error } = await query.limit(POS118_MAX_JOBS + 1);
    if (error) return fail("checkout_print_status_unavailable", "Unable to check print queue.", 503);
    const jobs = data ?? [];
    const status = jobs.length > POS118_MAX_JOBS ? "unknown" : getPos118ProfilePrintStatus(jobs, document === "notice" ? ids : null);
    // Optional automatic drawer observation only. Exact same cashier/session,
    // shift/device and order; no yet-unidentified event is called opened.
    let drawerStatus: ReturnType<typeof getPos118DrawerCommandStatus> | undefined;
    if (includeDrawer) {
      if (!session.shift_id) drawerStatus = "unknown";
      else {
        const { data: drawerEvents, error: drawerError } = await client.from("cash_drawer_events")
          .select("command_status")
          .eq("tenant_id", session.tenant_id)
          .eq("branch_id", session.branch_id)
          .eq("session_id", session.id)
          .eq("user_id", session.user_id)
          .eq("shift_id", session.shift_id)
          .eq("pos_device_id", POS118_DEVICE_ID)
          .eq("order_id", orderId)
          .eq("trigger_source", "cash_payment")
          .in("printer_profile_id", [...POS118_PRINT_PROFILE_IDS])
          .limit(2);
        drawerStatus = drawerError ? "unknown" : getPos118DrawerCommandStatus(drawerEvents ?? []);
      }
    }
    const response = ok({ status, ...(includeDrawer ? { drawer_status: drawerStatus } : {}) });
    response.headers.set("Cache-Control", "private, no-store");
    return response;
  } catch {
    return fail("checkout_print_status_unavailable", "Unable to check print queue.", 401);
  }
}
