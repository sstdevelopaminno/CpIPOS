import { calculateRestaurantIngredientPrice, type ExtraPortion } from "./ingredient-pricing";

export type RestaurantOrderType = "dine_in" | "takeaway";
export type RestaurantSaleChoice = {
  productId: string; orderType: RestaurantOrderType; priceKind: "normal" | "special";
  includedIngredientId: string | null; extraPortions: ExtraPortion[];
};
export type RestaurantLinkedChoice = {
  ingredientId: string; name: string; extraPortionPriceSatang: number | null;
  quantityPerItem: number; revision: number;
};

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
export function validRestaurantId(value: unknown): value is string {
  return typeof value === "string" && UUID.test(value);
}
export function parseRestaurantSaleChoice(raw: unknown): RestaurantSaleChoice {
  if (!raw || typeof raw !== "object" || Array.isArray(raw)) throw new Error("invalid_restaurant_choice");
  const row = raw as Record<string, unknown>;
  if (!validRestaurantId(row.productId) || (row.includedIngredientId !== null && !validRestaurantId(row.includedIngredientId)) ||
      (row.orderType !== "dine_in" && row.orderType !== "takeaway") ||
      (row.priceKind !== "normal" && row.priceKind !== "special") ||
      !Array.isArray(row.extraPortions) || row.extraPortions.length > 20) throw new Error("invalid_restaurant_choice");
  const extraPortions = row.extraPortions.map((item: unknown): ExtraPortion => {
    if (!item || typeof item !== "object" || Array.isArray(item)) throw new Error("invalid_extra_portion");
    const entry = item as Record<string, unknown>;
    if (!validRestaurantId(entry.ingredientId) || typeof entry.quantity !== "number" ||
        !Number.isInteger(entry.quantity) || entry.quantity < 1 || entry.quantity > 10) throw new Error("invalid_extra_portion");
    return { ingredientId: entry.ingredientId, quantity: entry.quantity };
  });
  if (extraPortions.reduce((sum, entry) => sum + entry.quantity, 0) > 10) throw new Error("too_many_extra_portions");
  return { productId: row.productId, orderType: row.orderType, priceKind: row.priceKind, includedIngredientId: row.includedIngredientId, extraPortions };
}

export function authoritativeRestaurantQuote(input: {
  choice: RestaurantSaleChoice; normalPriceSatang: number; specialPriceSatang: number | null;
  linked: readonly RestaurantLinkedChoice[];
}) {
  const result = calculateRestaurantIngredientPrice({
    normalPriceSatang: input.normalPriceSatang, specialPriceSatang: input.specialPriceSatang,
    priceKind: input.choice.priceKind, includedIngredientId: input.choice.includedIngredientId,
    extraPortions: input.choice.extraPortions, linkedIngredients: input.linked
  });
  if (input.choice.includedIngredientId === null)
    return { ...result, includedIngredientId: null, priceKind: input.choice.priceKind, portions: [] };
  const amounts = new Map<string, number>([[input.choice.includedIngredientId, 1]]);
  for (const extra of input.choice.extraPortions) amounts.set(extra.ingredientId, (amounts.get(extra.ingredientId) ?? 0) + extra.quantity);
  const portions = [...amounts].sort(([a], [b]) => a.localeCompare(b)).map(([id, portionCount]) => {
    const linked = input.linked.find(row => row.ingredientId === id);
    if (!linked || !Number.isFinite(linked.quantityPerItem) || linked.quantityPerItem <= 0 ||
        !Number.isSafeInteger(linked.revision) || linked.revision <= 0) throw new Error("invalid_restaurant_ingredient_config");
    return { ingredientId: id, name: linked.name, portionCount, recipeQuantityPerPortion: linked.quantityPerItem,
      extraPriceSatang: linked.extraPortionPriceSatang, configRevision: linked.revision };
  });
  // Quote only. Do not use this as a stock movement or a committed price.
  // The order transaction must compare the authoritative revision and apply recipe delta atomically.
  return { ...result, includedIngredientId: input.choice.includedIngredientId, priceKind: input.choice.priceKind, portions };
}
