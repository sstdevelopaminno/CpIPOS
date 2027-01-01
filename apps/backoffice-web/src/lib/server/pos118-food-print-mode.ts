import "server-only";
import { PosGuardError, type PosSessionRow } from "@/lib/pos-session-guard";
import { assertPos118FeatureSession, pos118FeatureAuth } from "@/lib/server/pos118-shift-features";
import { POS118_FOOD_PRINT_ZONE_ID } from "@/lib/pos/pos118-existing-choice";
import { getPrimarySupabaseServiceClient } from "@/lib/supabase-admin";
import { mutateKitchenConfiguration } from "@/lib/services/kitchen-config-service";

export type Pos118FoodPrintMode = "kitchen" | "direct_print";

// Use the already deployed KDS flag, rather than changing ticket generation,
// printer routing, receipt selection, or the idempotent order transaction.
async function loadVerifiedZone(session: PosSessionRow) {
  assertPos118FeatureSession(session);
  const db = getPrimarySupabaseServiceClient();
  const { data, error } = await db.from("kitchen_zones")
    .select("id,kds_enabled,default_printer_id")
    .eq("tenant_id", session.tenant_id).eq("branch_id", session.branch_id)
    .eq("is_active", true).limit(2);
  const zone = data?.[0];
  if (error || data?.length !== 1 || !zone || zone.id !== POS118_FOOD_PRINT_ZONE_ID ||
      typeof zone.kds_enabled !== "boolean" || !zone.default_printer_id) {
    throw new PosGuardError("pos118_food_mode_unavailable", "ไม่สามารถยืนยันโซนครัวและเครื่องพิมพ์เดิมได้", 409);
  }
  return { id: zone.id, kds_enabled: zone.kds_enabled, default_printer_id: zone.default_printer_id };
}

export async function readPos118FoodPrintMode(session: PosSessionRow): Promise<Pos118FoodPrintMode> {
  const zone = await loadVerifiedZone(session);
  return zone.kds_enabled ? "kitchen" : "direct_print";
}

export async function savePos118FoodPrintMode(session: PosSessionRow, mode: Pos118FoodPrintMode) {
  assertPos118FeatureSession(session);
  if (session.role !== "owner" && session.role !== "manager") {
    throw new PosGuardError("pos118_food_mode_forbidden", "ต้องใช้สิทธิ์เจ้าของร้านหรือผู้จัดการ", 403);
  }
  const zone = await loadVerifiedZone(session);
  if (zone.kds_enabled === (mode === "kitchen")) return mode;
  const db = getPrimarySupabaseServiceClient();
  // Switch while no table bill is open. No transaction or print job is
  // cancelled/replayed here; an existing order remains authoritative.
  const [bills, orders, printer] = await Promise.all([
    db.from("table_bill_sessions").select("id", { count: "exact", head: true })
      .eq("tenant_id", session.tenant_id).eq("branch_id", session.branch_id).is("closed_at", null),
    db.from("orders").select("id", { count: "exact", head: true })
      .eq("tenant_id", session.tenant_id).eq("branch_id", session.branch_id).eq("status", "queued"),
    db.from("printer_profiles").select("id,enabled")
      .eq("tenant_id", session.tenant_id).eq("branch_id", session.branch_id)
      .eq("id", zone.default_printer_id).maybeSingle()
  ]);
  if (bills.error || bills.count === null || orders.error || orders.count === null || printer.error) {
    throw new PosGuardError("pos118_food_mode_unavailable", "ไม่สามารถยืนยันสถานะบิลหรือเครื่องพิมพ์ได้", 503);
  }
  if (bills.count > 0 || orders.count > 0) throw new PosGuardError("pos118_food_mode_open_bill", "กรุณาปิดบิลและรายการค้างทั้งหมดก่อนเปลี่ยนโหมด", 409);
  if (mode === "direct_print" && printer.data?.enabled !== true) {
    throw new PosGuardError("pos118_food_mode_printer_unavailable", "กรุณาตรวจสอบเครื่องพิมพ์ใบอาหารก่อนเปลี่ยนโหมด", 409);
  }
  // Existing service enforces tenant/branch and manager scope and audits the
  // single zone change. No broad or caller-selected zone/tenant mutation.
  await mutateKitchenConfiguration(pos118FeatureAuth(session), {
    action: "zone.kds", zone_id: POS118_FOOD_PRINT_ZONE_ID, kds_enabled: mode === "kitchen"
  });
  const actual = await readPos118FoodPrintMode(session);
  if (actual !== mode) throw new PosGuardError("pos118_food_mode_unavailable", "ไม่สามารถยืนยันการตั้งค่าใหม่ได้", 503);
  return actual;
}
