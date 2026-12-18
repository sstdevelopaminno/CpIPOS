import "server-only";
import { huaOrientationScopeKey } from "@/lib/hua-pos-orientation";
import { isCustomPosMenuVisible } from "@/lib/pos-menu-policy";
import { getTenantPosMenuOverrides, isTenantCustomPosPackage } from "@/lib/server/pos-menu-policy-service";
import type { PosSessionRow } from "@/lib/pos-session-guard";

// This visual preference grants no sales, branch, device, or management privileges.
export async function loadHuaOrientationKey(session: PosSessionRow): Promise<string | null> {
  const key = huaOrientationScopeKey(session);
  if (!key) return null;
  try {
    if (!await isTenantCustomPosPackage(session.tenant_id)) return null;
    const policy = await getTenantPosMenuOverrides(session.tenant_id);
    return isCustomPosMenuVisible("main.settings", policy, true) &&
      isCustomPosMenuVisible("settings.placement", policy, true) ? key : null;
  } catch { return null; }
}
