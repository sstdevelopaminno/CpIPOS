/** Explicit preview + synthetic tenant allowlist + dedicated Supabase project.
 * RW is a reusable CUSTOM business profile. This is a temporary UAT release
 * fence, not a customer licence, and never grants access to production.
 */
// Both existing live data planes are forbidden in UAT.
const LIVE_PROJECT_REFS = new Set(["deejlitaivfnsbwqdugy", "wznixoeezgyhtwurcswb"]);
const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

export function rwWarehouseUatAllowed(tenantId: string, env: {
  VERCEL_ENV?: string;
  RW_WAREHOUSE_UAT_ENABLED?: string;
  RW_WAREHOUSE_UAT_TENANT_ID?: string;
  RW_WAREHOUSE_UAT_TENANT_IDS?: string;
  NEXT_PUBLIC_SUPABASE_URL?: string;
  RW_WAREHOUSE_UAT_PROJECT_REF?: string;
}): boolean {
  const ref = env.RW_WAREHOUSE_UAT_PROJECT_REF;
  if (env.VERCEL_ENV !== "preview" || env.RW_WAREHOUSE_UAT_ENABLED !== "true" ||
      !UUID.test(tenantId) || !ref || !/^[a-z0-9]{20}$/.test(ref) || LIVE_PROJECT_REFS.has(ref)) return false;

  // A supplied plural configuration takes precedence. Malformed or ambiguous
  // configuration fails closed; do not fall back to a permissive tenant match.
  const raw = env.RW_WAREHOUSE_UAT_TENANT_IDS ?? env.RW_WAREHOUSE_UAT_TENANT_ID;
  const ids = raw?.split(",").map(id => id.trim().toLowerCase()) ?? [];
  if (!ids.length || ids.length > 20 || ids.some(id => !UUID.test(id)) ||
      new Set(ids).size !== ids.length || !ids.includes(tenantId.toLowerCase())) return false;
  if (env.RW_WAREHOUSE_UAT_TENANT_IDS === undefined && ids.length !== 1) return false;
  if (env.RW_WAREHOUSE_UAT_TENANT_IDS !== undefined &&
      env.RW_WAREHOUSE_UAT_TENANT_ID !== undefined &&
      !ids.includes(env.RW_WAREHOUSE_UAT_TENANT_ID.trim().toLowerCase())) return false;

  try {
    const url = new URL(env.NEXT_PUBLIC_SUPABASE_URL ?? "");
    return url.origin === "https://" + ref + ".supabase.co" && url.pathname === "/" &&
      !url.username && !url.password && !url.search && !url.hash;
  } catch { return false; }
}
