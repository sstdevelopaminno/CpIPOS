// Resume only presentation state belonging to the already authenticated POS118
// entry. Storage is never an entitlement, transaction or table-access authority.
import { POS118_CHOICE_SCOPE } from "./pos118-existing-choice";
import type { PosScopeIdentity, PosStartupSalesMode } from "../pos-sales-mode-preferences";

type ReadStorage = (key: string) => string | null;
const uuid = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const validId = (value: unknown): string | null => typeof value === "string" && uuid.test(value) ? value : null;

export function resolvePos118SalesReentry(args: {
  exactStationEntry: boolean;
  scope: PosScopeIdentity;
  read: ReadStorage;
  defaultMode: PosStartupSalesMode;
  grants: { dine_in: boolean; takeaway: boolean };
}): { mode: PosStartupSalesMode; tableId: string | null } | null {
  const { scope, read, grants, defaultMode } = args;
  if (!args.exactStationEntry || scope.tenantId !== POS118_CHOICE_SCOPE.tenant_id ||
      scope.branchId !== POS118_CHOICE_SCOPE.branch_id) return null;
  try {
    if (read("pos_scope_v001") !== `${scope.tenantId}:${scope.branchId}`) return null;
    const selected = validId(read("pos_dine_in_selected_table_v001"));
    const storedActive = JSON.parse(read("pos_active_order_v001") ?? "null");
    const active = storedActive?.id && storedActive?.order_no && storedActive?.status ? storedActive : null;
    const activeTable = active?.order_type === "dine_in" ? validId(active.table_id) : null;
    // Never choose between two conflicting active identities or open a mode
    // that IT has revoked. Existing draft recovery remains fail-closed.
    if (selected && active && active.order_type !== "dine_in") return null;
    if (selected && activeTable && selected !== activeTable) return null;
    if (active && active.order_type !== "takeaway" && !activeTable) return null;
    const tableId = selected ?? activeTable;
    if (tableId) return grants.dine_in ? { mode: "dine_in", tableId } : null;
    const cart = JSON.parse(read("pos_sales_cart_v012") ?? "null");
    if (grants.takeaway && ((Array.isArray(cart) && cart.length > 0) || active?.order_type === "takeaway")) {
      return { mode: "home", tableId: null };
    }
    return { mode: defaultMode, tableId: null };
  } catch {
    // Corrupt/unavailable storage is not a reason to bypass the existing gate.
    return null;
  }
}
