/** Per-menu manager policy; no pricing, inventory, or checkout authority. */
export type MenuChoiceMode = "none" | "optional" | "required";
export type MenuChoicePolicy = { selection_mode: MenuChoiceMode | null; choice_ingredient_ids: string[]; revision: number };
export type MenuChoiceWrite = { product_id: string; selection_mode: MenuChoiceMode; choice_ingredient_ids: string[]; expected_revision: number };
const uuid = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
export function isMenuChoiceUuid(x: unknown): x is string { return typeof x === "string" && uuid.test(x); }
export function isMenuChoiceMode(x: unknown): x is MenuChoiceMode { return x === "none" || x === "optional" || x === "required"; }
function validRevision(x: unknown, min = 0): x is number {
  return typeof x === "number" && Number.isSafeInteger(x) && x >= min && x < Number.MAX_SAFE_INTEGER;
}
function ids(x: unknown): string[] {
  if (!Array.isArray(x) || x.length < 1 || x.length > 100 || !x.every(isMenuChoiceUuid)) throw new Error("invalid_choice_ids");
  const normalized = x.map(id => id.toLowerCase());
  if (new Set(normalized).size !== normalized.length) throw new Error("duplicate_choice_id");
  return normalized;
}
export function parseMenuChoicePolicy(raw: unknown): MenuChoicePolicy {
  if (!raw || typeof raw !== "object") throw new Error("invalid_policy");
  const r = raw as Record<string, unknown>;
  if (!validRevision(r.revision)) throw new Error("invalid_revision");
  if (r.revision === 0 && r.selection_mode === null && (r.choice_ingredient_ids === null || (Array.isArray(r.choice_ingredient_ids) && r.choice_ingredient_ids.length === 0))) {
    return { selection_mode: null, choice_ingredient_ids: [], revision: 0 };
  }
  if (r.revision === 0 || !isMenuChoiceMode(r.selection_mode)) throw new Error("invalid_policy");
  return { selection_mode: r.selection_mode, choice_ingredient_ids: ids(r.choice_ingredient_ids), revision: r.revision };
}
export function parseMenuChoiceWrite(raw: unknown): MenuChoiceWrite {
  if (!raw || typeof raw !== "object" || Array.isArray(raw)) throw new Error("invalid_write");
  const r = raw as Record<string, unknown>;
  if (Object.keys(r).sort().join(",") !== "choice_ingredient_ids,expected_revision,product_id,selection_mode" ||
      !isMenuChoiceUuid(r.product_id) || !isMenuChoiceMode(r.selection_mode) || !validRevision(r.expected_revision)) throw new Error("invalid_write");
  return { product_id: r.product_id.toLowerCase(), selection_mode: r.selection_mode,
    choice_ingredient_ids: ids(r.choice_ingredient_ids), expected_revision: r.expected_revision };
}
export function confirmMenuChoiceSave(result: MenuChoicePolicy, expected: MenuChoiceWrite) {
  if (result.revision !== expected.expected_revision + 1 || result.selection_mode !== expected.selection_mode ||
      JSON.stringify(result.choice_ingredient_ids) !== JSON.stringify(expected.choice_ingredient_ids)) throw new Error("unconfirmed_policy");
  return result;
}
export function classifyMenuChoice<T extends { ingredient_id: string }>(catalog: readonly T[], selected: readonly string[]) {
  const known = new Set(catalog.map(row => row.ingredient_id));
  return { choices: catalog.filter(row => selected.includes(row.ingredient_id)),
    fixed: catalog.filter(row => !selected.includes(row.ingredient_id)),
    stale: selected.filter(id => !known.has(id)) };
}
