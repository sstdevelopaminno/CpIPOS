import { fail,ok } from "@/lib/http";
import { PosGuardError,requirePermission,requirePosSession } from "@/lib/pos-session-guard";
import { isPos118ChoiceScope } from "@/lib/pos/pos118-existing-choice";
import { savePos118MenuOrder } from "@/lib/pos/pos118-menu-order-store";

async function scope() {
  const value=await requirePosSession();
  requirePermission(value,"sale:create");
  if(!isPos118ChoiceScope(value.session)||!value.branch?.name) throw new PosGuardError("pos118_menu_scope","Outside POS118 scope",403);
  return value;
}
function failed(error:unknown) {
  return error instanceof PosGuardError ? fail(error.code,error.message,error.status) : fail("pos118_menu_sync_failed","Unable to sync menu order",409);
}
const canManageMenuOrder = (role: unknown) => role === "owner" || role === "manager";
export async function GET() {
  try { const s=await scope(); return ok({branch_name:s.branch!.name,can_manage:canManageMenuOrder(s.session.role)}); } catch(e) { return failed(e); }
}
export async function POST(request:Request) {
  try {
    const s=await scope();
    if(!canManageMenuOrder(s.session.role)) return fail("pos118_menu_forbidden","Owner or manager only",403);
    const text=await request.text();
    if(text.length>64000) return fail("pos118_menu_payload","Invalid menu order",422);
    const body=JSON.parse(text);
    if(!body||!Array.isArray(body.categories)||!body.products||typeof body.products!=="object"||Array.isArray(body.products)) return fail("pos118_menu_payload","Invalid menu order",422);
    return ok(await savePos118MenuOrder(body));
  } catch(e) { return failed(e); }
}
