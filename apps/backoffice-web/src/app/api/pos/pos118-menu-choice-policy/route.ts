import { requirePosSession } from "@/lib/pos-session-guard";
import { getSupabaseServiceClient } from "@/lib/supabase-admin";
import { isPos118MenuChoiceManagerEnabled } from "@/lib/pos118/menu-choice-policy-server";
import { parsePos118Choices } from "@/lib/pos118/ingredient-choice-model";
import { isMenuChoiceUuid, parseMenuChoicePolicy, parseMenuChoiceWrite, confirmMenuChoiceSave, type MenuChoiceWrite } from "@/lib/pos118/menu-choice-policy-model";
import { fail, ok } from "@/lib/http";

function noStore(response: Response) {
  response.headers.set("Cache-Control", "private, no-store");
  return response;
}
async function manage(productId: unknown, write: MenuChoiceWrite | null) {
  try {
    if (process.env.POS118_MENU_CHOICE_MANAGER_ENABLED !== "true") return noStore(fail("not_found", "Not found", 404));
    const scope = await requirePosSession();
    if (!await isPos118MenuChoiceManagerEnabled(scope, scope.session.branch_id)) {
      return noStore(fail("pos118_menu_scope", "ไม่มีสิทธิ์จัดการตัวเลือกเมนู", 403));
    }
    if (!isMenuChoiceUuid(productId)) return noStore(fail("pos118_menu_invalid", "รหัสเมนูไม่ถูกต้อง", 422));
    const id = productId.toLowerCase();
    const client = getSupabaseServiceClient();
    // Cookie-derived session only. SQL rechecks live scope and revision with each write.
    const result = await client.rpc("pos118_menu_choice_manage_v1", {
      p_session_id: scope.session.id, p_product_id: id,
      p_mode: write?.selection_mode ?? null, p_ids: write?.choice_ingredient_ids ?? null,
      p_expected_revision: write?.expected_revision ?? null
    });
    if (result.error) return noStore(fail("pos118_menu_unavailable", "ยังไม่ยืนยันผล กรุณาอ่านค่าล่าสุด", 503));
    if (!Array.isArray(result.data) || result.data.length !== 1) {
      return noStore(fail("pos118_menu_conflict", "ไม่พบเมนูที่อนุญาตหรือมีการเปลี่ยนแปลง กรุณาอ่านค่าล่าสุด", write ? 409 : 403));
    }
    // A write returns only the exact revision-checked result, not a second read or replay.
    const policy = parseMenuChoicePolicy(result.data[0]);
    if (write) {
      confirmMenuChoiceSave(policy, write);
      return noStore(ok({ product_id: id, policy }));
    }
    const catalog = await client.rpc("pos118_ingredient_choices_v1", { p_session_id: scope.session.id, p_product_id: id });
    if (catalog.error) return noStore(fail("pos118_menu_unavailable", "ตรวจสอบสูตรวัตถุดิบไม่ได้", 503));
    return noStore(ok({ product_id: id, policy, ingredients: parsePos118Choices(catalog.data) }));
  } catch {
    return noStore(fail("pos118_menu_unavailable", "ไม่สามารถยืนยันข้อมูล กรุณาอ่านค่าล่าสุด", 503));
  }
}
export async function GET(req: Request) {
  return manage(new URL(req.url).searchParams.get("product_id"), null);
}
async function readBoundedJson(req: Request): Promise<unknown> {
  if (!req.body) throw new Error("missing_body");
  const reader = req.body.getReader();
  const decoder = new TextDecoder("utf-8", { fatal: true });
  let total = 0, body = "";
  try {
    for (;;) {
      const chunk = await reader.read();
      if (chunk.done) break;
      total += chunk.value.byteLength;
      if (total > 8192) { void reader.cancel().catch(() => {}); throw new Error("body_too_large"); }
      body += decoder.decode(chunk.value, { stream: true });
    }
    return JSON.parse(body + decoder.decode());
  } finally { reader.releaseLock(); }
}
export async function POST(req: Request) {
  if (process.env.POS118_MENU_CHOICE_MANAGER_ENABLED !== "true") return noStore(fail("not_found", "Not found", 404));
  if (req.headers.get("origin") !== new URL(req.url).origin ||
      req.headers.get("content-type")?.split(";")[0].trim().toLowerCase() !== "application/json") {
    return noStore(fail("pos118_menu_scope", "คำขอไม่ถูกต้อง", 403));
  }
  let write: MenuChoiceWrite;
  try { write = parseMenuChoiceWrite(await readBoundedJson(req)); }
  catch { return noStore(fail("pos118_menu_invalid", "ข้อมูลตัวเลือกเมนูไม่ถูกต้อง", 422)); }
  return manage(write.product_id, write);
}
