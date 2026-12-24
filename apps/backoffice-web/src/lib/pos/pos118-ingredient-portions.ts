// Pure domain contract for the POS-118 ingredient-portions pilot.
// Not a production entry point. Caller MUST authenticate and load the scoped,
// product-linked catalog and configured base selling price from the server.
export type IngredientPortionCatalogEntry = {
  ingredientId: string;
  // Quantity in thousandths of the recipe's base unit; 1 gram = 1000.
  quantityPerPortionMilliUnits: number;
  // Selling surcharge (NOT inventory cost). Null means not configured.
  extraPriceSatang: number | null;
};

export type IngredientPortionSelection = {
  ingredientId: string;
  portions: number;
};

export type IngredientPortionQuoteInput = {
  basePriceSatang: number;
  itemQuantity: number;
  primaryIngredientId: string;
  selections: readonly IngredientPortionSelection[];
  catalog: readonly IngredientPortionCatalogEntry[];
};

function nonnegativeInteger(value: number): number {
  if (!Number.isSafeInteger(value) || value < 0) throw new Error("INVALID_NONNEGATIVE_INTEGER");
  return value;
}

function positiveInteger(value: number): number {
  if (nonnegativeInteger(value) === 0) throw new Error("INVALID_POSITIVE_INTEGER");
  return value;
}

function id(value: string): string {
  if (typeof value !== "string" || value.trim() === "" || value.trim() !== value) {
    throw new Error("INVALID_INGREDIENT_ID");
  }
  return value;
}

export function quoteIngredientPortions(input: IngredientPortionQuoteInput) {
  const base = nonnegativeInteger(input.basePriceSatang);
  const itemQuantity = positiveInteger(input.itemQuantity);
  const primary = id(input.primaryIngredientId);
  const byId = new Map<string, IngredientPortionCatalogEntry>();

  for (const entry of input.catalog) {
    const key = id(entry.ingredientId);
    if (byId.has(key)) throw new Error("DUPLICATE_CATALOG_INGREDIENT");
    positiveInteger(entry.quantityPerPortionMilliUnits);
    if (entry.extraPriceSatang !== null) nonnegativeInteger(entry.extraPriceSatang);
    byId.set(key, entry);
  }

  const seen = new Set<string>();
  let surchargeSatang = 0;
  const portions = input.selections.map(selection => {
    const ingredientId = id(selection.ingredientId);
    const count = positiveInteger(selection.portions);
    if (seen.has(ingredientId)) throw new Error("DUPLICATE_SELECTED_INGREDIENT");
    seen.add(ingredientId);

    const entry = byId.get(ingredientId);
    if (!entry) throw new Error("INGREDIENT_NOT_LINKED");
    // Exactly one included portion per sold item. The chosen primary gets it,
    // independent of input ordering or the price of other ingredient choices.
    const includedPortions = ingredientId === primary ? 1 : 0;
    const extraPortions = count - includedPortions;
    if (extraPortions > 0 && entry.extraPriceSatang === null) {
      throw new Error("EXTRA_PRICE_NOT_CONFIGURED");
    }
    const extraPriceSatang = entry.extraPriceSatang;
    const extraTotalSatang = nonnegativeInteger(extraPortions * (extraPriceSatang ?? 0));
    surchargeSatang = nonnegativeInteger(surchargeSatang + extraTotalSatang);
    const selectedQuantityPerItemMilliUnits = positiveInteger(
      count * entry.quantityPerPortionMilliUnits
    );

    return {
      ingredientId,
      portions: count,
      includedPortions,
      extraPortions,
      extraPriceSatang,
      extraTotalSatang,
      quantityPerPortionMilliUnits: entry.quantityPerPortionMilliUnits,
      selectedQuantityPerItemMilliUnits,
      // Only selected choice ingredients appear; non-choice recipe requirements
      // are handled separately by the eventual atomic stock transaction.
      stockQuantityMilliUnits: positiveInteger(selectedQuantityPerItemMilliUnits * itemQuantity),
    };
  });

  if (!seen.has(primary)) throw new Error("PRIMARY_INGREDIENT_NOT_SELECTED");

  const unitPriceSatang = nonnegativeInteger(base + surchargeSatang);
  return {
    basePriceSatang: base,
    primaryIngredientId: primary,
    itemQuantity,
    surchargeSatang,
    unitPriceSatang,
    lineTotalSatang: nonnegativeInteger(unitPriceSatang * itemQuantity),
    portions,
  };
}

// Optional optimistic check for a cashier's stale/tampered displayed unit price.
// Never trust the claim as the actual sale amount; persist the server quote.
export function verifyIngredientPortionUnitPrice(
  input: IngredientPortionQuoteInput,
  claimedUnitPriceSatang: number
) {
  const quote = quoteIngredientPortions(input);
  if (nonnegativeInteger(claimedUnitPriceSatang) !== quote.unitPriceSatang) {
    throw new Error("INGREDIENT_PRICE_MISMATCH");
  }
  return quote;
}
