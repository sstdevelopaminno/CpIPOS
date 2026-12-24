// Exact owner-approved pilot inventory and device identities. These are identifiers,
// not secrets or authorization tokens. Never accept a scope from a request body.
export const POS118_INGREDIENT_SCOPE = {
  tenant_id: "81c69db0-930a-4312-9319-80fcf61b4449",
  branch_id: "98845064-c288-42ad-bf7c-80185e40c90b",
  device_id: "03af6b52-18e3-4a55-a480-8d10ba51d354",
  device_code: "POS-118",
} as const;

export const POS118_NOODLE_IDS = [
  "e14a2fee-37ca-465f-82c7-686ec7b362c6",
  "f17d5446-abdf-4ad2-a64e-c02c4df7acc2",
  "59072ed3-c403-4dc2-918c-c9731633945e",
  "350d37d3-f17b-452d-965a-d6503901bcec",
  "544ada52-15fb-492d-8ff2-2bd74fda6443",
  "a9611df7-dd38-45e0-a763-9ee9d1ab328b",
  "2bb05d57-628a-4bb7-9e9e-69872dcef69a",
] as const;

// Explicit verified eight noodle dishes; no soup-only dishes or wildcard names.
export const POS118_NOODLE_PRODUCT_IDS = [
  "3e1cb8af-4106-4922-8566-0f2f7637a35e",
  "137ea7f3-88e6-48a2-a327-4e9187db3ac8",
  "f5635f3d-4a64-41c8-9f9b-b7198eaa6976",
  "44932e7d-5c5e-44d2-a8d2-c610539b042f",
  "4a0df799-ce20-4b6d-87d2-733545b574c2",
  "8ec4db72-dbd8-4546-bcc4-0bd03ed2dc84",
  "dc9da1b2-f2f3-43a1-b210-579cd5d8862f",
  "4a938dae-8866-44ae-8fcb-e58a41ee353e",
] as const;
const noodleIds = new Set<string>(POS118_NOODLE_IDS);
const productIds = new Set<string>(POS118_NOODLE_PRODUCT_IDS);

type TrustedSessionScope = {
  tenant_id?: string | null;
  branch_id?: string | null;
  user_id?: string | null;
  role?: string | null;
  status?: string | null;
  device_id?: string | null;
  device_code?: string | null;
  shift_id?: string | null;
};

function isPilotBranch(scope: TrustedSessionScope) {
  return scope.tenant_id === POS118_INGREDIENT_SCOPE.tenant_id &&
    scope.branch_id === POS118_INGREDIENT_SCOPE.branch_id &&
    scope.status === "active" && Boolean(scope.user_id);
}

// Admin may configure the scoped branch from its authorized manager session.
// POS itself is gated separately by the exact registered terminal.
export function pos118RateAdminAllowed(scope: TrustedSessionScope, enabled: string | undefined) {
  return enabled === "true" && isPilotBranch(scope) && (scope.role === "owner" || scope.role === "manager");
}

export function pos118IngredientQuoteAllowed(scope: TrustedSessionScope, enabled: string | undefined) {
  return enabled === "true" && isPilotBranch(scope) && Boolean(scope.shift_id) &&
    scope.device_id === POS118_INGREDIENT_SCOPE.device_id &&
    scope.device_code === POS118_INGREDIENT_SCOPE.device_code &&
    (scope.role === "owner" || scope.role === "manager" || scope.role === "staff");
}

export function isPos118NoodleId(value: unknown): value is string {
  return typeof value === "string" && noodleIds.has(value);
}

export function isPos118NoodleProductId(value: unknown): value is string {
  return typeof value === "string" && productIds.has(value);
}

// Exact numeric(12,2) selling-price bound in satang. Blank is unset; explicit
// 0 is an authorized free extra. Reject exponent notation or partial amounts.
export const MAX_SATANG = 999999999999;
export function parseIngredientRateBaht(raw: unknown): number | null {
  if (typeof raw !== "string") throw new Error("INVALID_RATE");
  const value = raw.trim();
  if (!value) return null;
  const match = /^(0|[1-9]\d{0,9})(?:\.(\d{1,2}))?$/.exec(value);
  if (!match) throw new Error("INVALID_RATE");
  const satang = Number(match[1]) * 100 + Number((match[2] ?? "").padEnd(2, "0"));
  if (!Number.isSafeInteger(satang) || satang > MAX_SATANG) throw new Error("INVALID_RATE");
  return satang;
}

function record(raw: unknown): Record<string, unknown> {
  if (!raw || typeof raw !== "object" || Array.isArray(raw)) throw new Error("INVALID_REQUEST");
  return raw as Record<string, unknown>;
}

function exactKeys(raw: Record<string, unknown>, keys: readonly string[]) {
  const actual = Object.keys(raw);
  if (actual.length !== keys.length || actual.some(key => !keys.includes(key))) throw new Error("INVALID_REQUEST");
}

export function parsePos118RateEdit(raw: unknown) {
  const body = record(raw);
  exactKeys(body, ["ingredientId", "priceBaht", "expectedRevision"]);
  if (!isPos118NoodleId(body.ingredientId)) throw new Error("INGREDIENT_NOT_ALLOWED");
  if (typeof body.expectedRevision !== "number" || !Number.isSafeInteger(body.expectedRevision) ||
    body.expectedRevision < 0 || body.expectedRevision >= 2147483647) throw new Error("INVALID_REVISION");
  return {
    ingredientId: body.ingredientId,
    rateSatang: parseIngredientRateBaht(body.priceBaht),
    expectedRevision: body.expectedRevision,
  };
}

export function parsePos118PortionQuote(raw: unknown) {
  const body = record(raw);
  exactKeys(body, ["productId", "priceKind", "itemQuantity", "primaryIngredientId", "selections", "claimedUnitPriceSatang"]);
  if (!isPos118NoodleProductId(body.productId)) throw new Error("PRODUCT_NOT_ALLOWED");
  if (body.priceKind !== "regular" && body.priceKind !== "special") throw new Error("INVALID_PRICE_KIND");
  if (typeof body.itemQuantity !== "number" || !Number.isSafeInteger(body.itemQuantity) ||
    body.itemQuantity < 1 || body.itemQuantity > 999999999) throw new Error("INVALID_QUANTITY");
  if (!isPos118NoodleId(body.primaryIngredientId)) throw new Error("INGREDIENT_NOT_ALLOWED");
  if (!Array.isArray(body.selections) || body.selections.length < 1 || body.selections.length > POS118_NOODLE_IDS.length) {
    throw new Error("INVALID_SELECTIONS");
  }
  const selections = body.selections.map(rawSelection => {
    const selection = record(rawSelection);
    exactKeys(selection, ["ingredientId", "portions"]);
    if (!isPos118NoodleId(selection.ingredientId)) throw new Error("INGREDIENT_NOT_ALLOWED");
    if (typeof selection.portions !== "number" || !Number.isSafeInteger(selection.portions) ||
      selection.portions < 1 || selection.portions > 999999999) throw new Error("INVALID_QUANTITY");
    return { ingredientId: selection.ingredientId, portions: selection.portions };
  });
  if (typeof body.claimedUnitPriceSatang !== "number" || !Number.isSafeInteger(body.claimedUnitPriceSatang) ||
    body.claimedUnitPriceSatang < 0 || body.claimedUnitPriceSatang > MAX_SATANG) throw new Error("INVALID_PRICE");
  return {
    productId: body.productId,
    priceKind: body.priceKind,
    itemQuantity: body.itemQuantity,
    primaryIngredientId: body.primaryIngredientId,
    selections,
    claimedUnitPriceSatang: body.claimedUnitPriceSatang,
  } as const;
}

export type Pos118IngredientRateRow = {
  ingredientId: string;
  name: string;
  rateSatang: number | null;
  revision: number;
};
