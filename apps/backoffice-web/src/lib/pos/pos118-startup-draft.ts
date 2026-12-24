import { POS118_CHOICE_SCOPE } from "./pos118-existing-choice";
import type { PosScopeIdentity, PosStartupSalesMode } from "../pos-sales-mode-preferences";

type StorageReader = Pick<Storage, "getItem">;
type DraftGrants = { takeaway: boolean; dine_in: boolean };
const uuid = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const asRecord = (value: unknown): Record<string, unknown> | null =>
  value && typeof value === "object" && !Array.isArray(value) ? value as Record<string, unknown> : null;

/**
 * Match the existing sales module's restored mode before it mounts. The
 * authenticated caller must already have verified the exact POS118 station.
 * Local state may select only an already-authorized mode, never grant one.
 * No writes, clearing, replay, or changes to a transaction are allowed here.
 */
export function pos118RestoredStartupMode(
  storage: StorageReader, scope: PosScopeIdentity, verifiedStation: boolean, grants: DraftGrants
): PosStartupSalesMode | null {
  if (!verifiedStation || scope.tenantId !== POS118_CHOICE_SCOPE.tenant_id || scope.branchId !== POS118_CHOICE_SCOPE.branch_id) return null;
  try {
    if (storage.getItem("pos_scope_v001") !== `${scope.tenantId}:${scope.branchId}`) return null;
    const read = (key: string): unknown => JSON.parse(storage.getItem(key) ?? "null");
    const selected = storage.getItem("pos_dine_in_selected_table_v001");
    const active = asRecord(read("pos_active_order_v001"));
    // Hydration explicitly restores dine-in when this table key exists.
    // If a valid active order contradicts that table, leave the recovery guard intact.
    if (selected) {
      if (!uuid.test(selected) || !grants.dine_in) return null;
      if (active?.id && active.order_no && active.status &&
          (active.table_id !== selected || (active.order_type && active.order_type !== "dine_in"))) return null;
      return "dine_in";
    }
    const cart = read("pos_sales_cart_v012");
    const orders = read("pos_pending_submit_queue_v001");
    const legacy = read("pos_pending_submit_v012");
    const payments = read("pos_pending_payment_queue_v001");
    // Never infer a takeaway cart from ambiguous or table-linked work.
    if (!grants.takeaway || (active && (active.table_id || active.order_type !== "takeaway"))) return null;
    if ([cart, orders, payments].some(value => value !== null && !Array.isArray(value))) return null;
    const pending = [...(Array.isArray(orders) ? orders : []), ...(Array.isArray(payments) ? payments : []), ...(legacy ? [legacy] : [])];
    if (pending.some(value => {
      const payload = asRecord(asRecord(value)?.payload);
      return !payload || payload.order_type !== "takeaway" || Boolean(payload.table_id);
    })) return null;
    const hasWork = (Array.isArray(cart) && cart.length > 0) ||
      Boolean(active?.id && active.order_no && active.status) || pending.length > 0;
    return hasWork ? "home" : null;
  } catch {
    return null;
  }
}
