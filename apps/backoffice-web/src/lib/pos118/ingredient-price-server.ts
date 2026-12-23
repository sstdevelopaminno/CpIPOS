import "server-only";
import { POS118_INGREDIENT_PRICE_SCOPE } from "./ingredient-price-scope";
import { isTenantCustomPosPackage, isPosManagementMenuAllowed } from "@/lib/server/pos-menu-policy-service";
import { requireTenantFeature } from "@/lib/feature-gate";
import { featureForPosPermission } from "@/lib/pos-feature-map";
import type { PosSessionScope } from "@/lib/pos-session-guard";

// Cheap first gate: no extra calls for other tenants, branches, devices or roles.
// The database RPC enforces current authorization in the write statement itself.
export async function isPos118IngredientEditorEnabled(scope: PosSessionScope, selectedBranchId: string) {
  if (process.env.POS118_INGREDIENT_PRICE_EDITOR_ENABLED !== "true") return false;
  const s = scope.session, target = POS118_INGREDIENT_PRICE_SCOPE;
  if (s.tenant_id !== target.tenant_id || s.branch_id !== target.branch_id ||
      selectedBranchId !== target.branch_id || s.device_id !== target.device_id ||
      s.device_code !== target.device_code || s.status !== "active" ||
      !Number.isFinite(Date.parse(s.expires_at)) || Date.parse(s.expires_at) <= Date.now() ||
      !scope.user.is_active || !["owner", "manager"].includes(s.role) ||
      !scope.permissions.includes("inventory:view")) return false;
  if (!await isTenantCustomPosPackage(s.tenant_id) || !await isPosManagementMenuAllowed(s.tenant_id, "more.stock")) return false;
  const feature = featureForPosPermission("inventory:view");
  if (feature) await requireTenantFeature(s.tenant_id, feature, s.branch_id);
  return true;
}
