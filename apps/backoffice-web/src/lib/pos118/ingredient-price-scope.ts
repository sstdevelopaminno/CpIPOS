/** Only trusted server-derived facts may be supplied here. This predicate is not
 * an authorization boundary on its own; the future API must re-read these facts
 * and enforce them again at the private price write boundary. */
export const POS118_INGREDIENT_PRICE_SCOPE = {
  tenant_id: "81c69db0-930a-4312-9319-80fcf61b4449",
  branch_id: "98845064-c288-42ad-bf7c-80185e40c90b",
  device_id: "03af6b52-18e3-4a55-a480-8d10ba51d354",
  device_code: "POS-118"
} as const;
type ScopeFacts = {
  session: {
    id: string; user_id: string; role: string; status: string; expires_at: string;
    tenant_id: string; branch_id: string; device_id: string | null; device_code: string | null;
  };
  permissions: readonly string[];
  verifiedBranchRole: string | null;
  userActive: boolean;
  customPackage: boolean;
  stockMenuAllowed: boolean;
  selectedBranchId: string;
  device: {
    id: string; tenant_id: string; branch_id: string; device_code: string;
    status: string; is_active: boolean; is_locked: boolean;
  } | null;
};
export function canManagePos118IngredientPrices(facts: ScopeFacts, nowMs = Date.now()): boolean {
  const s = facts.session, d = facts.device, scope = POS118_INGREDIENT_PRICE_SCOPE;
  const role = facts.verifiedBranchRole;
  const expiry = Date.parse(s.expires_at);
  return Boolean(s.id && s.user_id) && s.status === "active" && Number.isFinite(expiry) && expiry > nowMs &&
    (role === "owner" || role === "manager") && s.role === role &&
    facts.permissions.includes("inventory:view") && facts.userActive === true &&
    facts.customPackage === true && facts.stockMenuAllowed === true &&
    facts.selectedBranchId === scope.branch_id &&
    s.tenant_id === scope.tenant_id && s.branch_id === scope.branch_id &&
    s.device_id === scope.device_id && s.device_code === scope.device_code &&
    d !== null && d.tenant_id === scope.tenant_id && d.branch_id === scope.branch_id &&
    d.id === scope.device_id && d.device_code === scope.device_code &&
    d.status === "active" && d.is_active === true && d.is_locked === false;
}

/** Exact authenticated device identity; never accept request body/header facts. */
export function pos118LegacySalesWriteBlocked(
  session: Pick<ScopeFacts["session"], "tenant_id" | "branch_id" | "device_id" | "device_code">,
  exclusiveEnabled: boolean
): boolean {
  const target = POS118_INGREDIENT_PRICE_SCOPE;
  return exclusiveEnabled && session.tenant_id === target.tenant_id &&
    session.branch_id === target.branch_id && session.device_id === target.device_id &&
    session.device_code === target.device_code;
}
