import { normalizeCategoryKey } from "@/lib/pos/category-normalization";

export type RwCatalogAccessInput = {
  enabled: string | undefined;
  role: string | null;
  sessionBranchId: string | null;
  requestedBranchId: string;
};
export function rwCatalogScopeAllowed(input: RwCatalogAccessInput): boolean {
  return input.enabled === "true" &&
    (input.role === "owner" || input.role === "manager") &&
    !!input.sessionBranchId && input.requestedBranchId === input.sessionBranchId;
}
export function rwCatalogReleaseAllowed(release: {stage?: unknown; catalog_enabled?: unknown} | null | undefined): boolean {
  return release?.stage === "readiness" && release.catalog_enabled === true;
}
export function rwCatalogProductMatches(
  item: {name: string; sku?: string | null; category?: string | null},
  search: string,
  category: string
): boolean {
  if (category !== "all" && normalizeCategoryKey(item.category) !== normalizeCategoryKey(category)) return false;
  const key = normalizeCategoryKey(search.normalize("NFKC"));
  if (!key) return true;
  return normalizeCategoryKey(`${item.name} ${item.sku ?? ""} ${item.category ?? ""}`.normalize("NFKC")).includes(key);
}
