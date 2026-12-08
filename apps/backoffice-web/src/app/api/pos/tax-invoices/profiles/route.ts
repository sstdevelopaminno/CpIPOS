import { appendAuditLog } from "@/lib/audit-log";
import { fail, ok } from "@/lib/http";
import { getPosApiAuthContext } from "@/lib/pos-api-auth";
import { requirePosSession } from "@/lib/pos-session-guard";
import { getSupabaseServiceClient } from "@/lib/supabase-admin";
import { enforceRateLimit } from "@/lib/server/rate-limit";
import { isJuristicLookupId, lookupDbdJuristic } from "@/lib/pos-tax-juristic-lookup";

const columns = "id,entity_type,display_name,tax_id,address_line,subdistrict,district,province,postal_code,is_active,created_at,updated_at";
const nc = (response: Response) => { response.headers.set("Cache-Control", "no-store"); return response; };
const uuid = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

async function context() {
  const auth = await getPosApiAuthContext({ requireBranchScope: true, requiredPermission: "receipts:view" });
  const { session } = await requirePosSession();
  if (!auth.tenantId || !auth.branchId || session.tenant_id !== auth.tenantId ||
      session.branch_id !== auth.branchId) throw new Error("pos_scope_mismatch");
  return { auth, tenantId: auth.tenantId, branchId: auth.branchId };
}
const canManage = (role: string | null | undefined) => role === "owner" || role === "manager";

export async function GET(request: Request) {
  try {
    const { auth, tenantId, branchId } = await context();
    if (!canManage(auth.branchRole)) return nc(fail("forbidden_role", "เฉพาะ Owner หรือ Manager", 403));
    const db = getSupabaseServiceClient();
    const params = new URL(request.url).searchParams;
    const search = (params.get("q") ?? "").trim();
    const pageText = params.get("page") ?? "1";
    const page = Number(pageText);
    const pageSize = 10;
    if (!/^[1-9]\d{0,5}$/.test(pageText) || !Number.isSafeInteger(page) ||
        search.length > 200 || /[%_*\\]/.test(search))
      return nc(fail("tax_profile_search_invalid", "คำค้นหาหรือเลขหน้าไม่ถูกต้อง", 422));
    let query = db.from("pos_tax_invoice_profiles").select(columns, { count: "exact" })
      .eq("tenant_id", tenantId).eq("branch_id", branchId).eq("is_active", false);
    // Single-column filter avoids PostgREST raw OR expressions and searches before pagination.
    if (search) query = query.ilike(/^\d+$/.test(search) ? "tax_id" : "display_name", "%" + search + "%");
    const q = await query.order("updated_at", { ascending: false }).order("id", { ascending: true })
      .range((page - 1) * pageSize, page * pageSize - 1);
    if (q.error) return nc(fail("tax_profiles_query_failed", "โหลดรายการที่ลบไม่สำเร็จ", 500));
    const profiles = q.data ?? [];
    // At most ten scoped count/latest queries, avoiding a silent 1,000-row invoice cap.
    const stats = await Promise.all(profiles.map(async row => {
      const inv = await db.from("pos_tax_invoices").select("issued_at", { count: "exact" })
        .eq("tenant_id", tenantId).eq("branch_id", branchId).eq("profile_id", row.id)
        .order("issued_at", { ascending: false }).limit(1);
      if (inv.error || inv.count === null) throw new Error("tax_invoice_query_failed");
      return { ...row, invoice_count: inv.count, last_issued_at: inv.data?.[0]?.issued_at ?? null };
    }));
    if (q.count === null) return nc(fail("tax_profiles_query_failed", "โหลดจำนวนทะเบียนไม่สำเร็จ", 500));
    return nc(ok({ profiles: stats, page, page_size: pageSize, total: q.count }));
  } catch { return nc(fail("tax_profile_scope_denied", "ไม่สามารถเข้าถึงทะเบียนผู้เสียภาษี", 403)); }
}

export async function POST(request: Request) {
  try {
    if (request.headers.get("origin") !== new URL(request.url).origin ||
        request.headers.get("content-type")?.split(";")[0].trim().toLowerCase() !== "application/json")
      return nc(fail("tax_profile_origin", "Same-origin JSON required", 403));
    const { auth, tenantId, branchId } = await context();
    const db = getSupabaseServiceClient();
    const raw = await request.json().catch(() => null);
    if (!raw || typeof raw !== "object" || Array.isArray(raw))
      return nc(fail("tax_profile_invalid", "ข้อมูลไม่ถูกต้อง", 422));
    if (raw.action === "lookup") {
      if (Object.keys(raw).some(k => !["action","tax_id","entity_type"].includes(k)) ||
          !["company","limited_partnership"].includes(raw.entity_type) || !isJuristicLookupId(raw.tax_id))
        return nc(fail("juristic_id_invalid", "ค้นหาเฉพาะเลขทะเบียนนิติบุคคล 13 หลัก", 422));
      const local = await db.from("pos_tax_invoice_profiles").select("id,is_active")
        .eq("tenant_id", tenantId).eq("branch_id", branchId).eq("tax_id", raw.tax_id)
        .order("is_active", { ascending: false }).limit(1).maybeSingle();
      if (local.error) return nc(fail("tax_profile_query_failed", "ตรวจสอบทะเบียนเดิมไม่สำเร็จ", 503));
      if (local.data) return nc(ok({ status: local.data.is_active ? "existing" : "archived" }));
      // External DBD is opt-in only after separate live acceptance. Keep local
      // duplicate/archived checks available and do not consume quota while disabled.
      if (process.env.POS_TAX_DBD_LOOKUP_ENABLED !== "true") return nc(ok({ status: "disabled" }));
      // Only external registry misses consume this dedicated quota. Never use a
      // client-provided scope, tax ID or IP as the limiter key.
      for (const quota of [
        { namespace: "tax-dbd-actor", key: JSON.stringify([tenantId, auth.userId]), max: 20 },
        { namespace: "tax-dbd-tenant", key: tenantId, max: 120 }
      ]) {
        const limit = await enforceRateLimit({ ...quota, windowMs: 60_000, failClosedOnBackendError: true });
        if (!limit.ok) {
          const unavailable = limit.source === "backend_unavailable";
          const response = nc(fail(unavailable ? "juristic_lookup_unavailable" : "juristic_lookup_rate_limited",
            "ระบบค้นหานิติบุคคลไม่พร้อมใช้งาน กรุณากรอกข้อมูลเองหรือลองใหม่ภายหลัง", unavailable ? 503 : 429));
          response.headers.set("Retry-After", String(Math.max(1, limit.retryAfterSeconds)));
          return response;
        }
      }
      return nc(ok(await lookupDbdJuristic(raw.tax_id)));
    }
    if (!canManage(auth.branchRole)) return nc(fail("forbidden_role", "เฉพาะ Owner หรือ Manager ลบ/คืนทะเบียนได้", 403));
    if (Object.keys(raw).some(k => !["action","profile_id"].includes(k)) ||
        !["archive","restore"].includes(raw.action) || typeof raw.profile_id !== "string" || !uuid.test(raw.profile_id))
      return nc(fail("tax_profile_invalid", "ข้อมูลไม่ถูกต้อง", 422));
    const active = raw.action === "restore";
    const q = await db.from("pos_tax_invoice_profiles")
      .update({ is_active: active, updated_by: auth.userId, updated_at: new Date().toISOString() })
      .eq("tenant_id", tenantId).eq("branch_id", branchId).eq("id", raw.profile_id)
      .eq("is_active", !active).select("id,tax_id,entity_type").maybeSingle();
    if (q.error?.code === "23505") return nc(fail("tax_profile_exists", "มีทะเบียนเลขนี้ที่ใช้งานอยู่แล้ว กรุณาตรวจสอบรายการเดิม", 409));
    if (q.error) return nc(fail("tax_profile_update_failed", "เปลี่ยนสถานะทะเบียนไม่สำเร็จ", 500));
    if (!q.data) return nc(fail("tax_profile_not_found", "ไม่พบรายการในสถานะและสาขานี้ กรุณาโหลดรายการใหม่", 404));
    const audit = await appendAuditLog({ tenantId, branchId, actorUserId: auth.userId,
      actorRole: auth.branchRole ?? auth.platformRole, action: active ? "tax_invoice_profile_restored" : "tax_invoice_profile_archived",
      targetTable: "pos_tax_invoice_profiles", targetId: String(q.data.id),
      metadata: { tax_id_last4: String(q.data.tax_id).slice(-4), entity_type: q.data.entity_type, is_active: active } });
    // Existing audit helper is best-effort; disclose failure rather than retry mutation.
    return nc(ok({ message: active ? "คืนทะเบียนสำเร็จ" : "ลบออกจากทะเบียนที่ใช้งานแล้ว (ประวัติใบกำกับยังอยู่)",
      audit_recorded: audit.inserted }));
  } catch { return nc(fail("tax_profile_scope_denied", "ไม่สามารถทำรายการ กรุณาตรวจสอบสิทธิ์และโหลดรายการใหม่", 403)); }
}
