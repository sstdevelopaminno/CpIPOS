/** Candidate THB/catalog pricing rule, in integer satang. Not wired into
 * live orders until authoritative branch configuration and validation ship.
 * The first selected portion is included in either configured menu price.
 * Extra portions may be of the same or different linked ingredient. */
export type RestaurantIngredientChoice = { ingredientId: string; extraPortionPriceSatang: number | null };
export type ExtraPortion = { ingredientId: string; quantity: number };
export function calculateRestaurantIngredientPrice(input: {
  normalPriceSatang: number;
  specialPriceSatang: number | null;
  priceKind: "normal" | "special";
  includedIngredientId: string | null;
  extraPortions: readonly ExtraPortion[];
  linkedIngredients: readonly RestaurantIngredientChoice[];
}): { basePriceSatang: number; extraPriceSatang: number; unitPriceSatang: number } {
  const validMoney = (value: unknown): value is number => typeof value === "number" && Number.isSafeInteger(value) && value >= 0;
  if (input.priceKind !== "normal" && input.priceKind !== "special") throw new Error("invalid_price_kind");
  const base = input.priceKind === "normal" ? input.normalPriceSatang : input.specialPriceSatang;
  if (!validMoney(base)) throw new Error("menu_price_unavailable");
  const choices = new Map<string, number | null>();
  for (const choice of input.linkedIngredients) {
    if (!choice.ingredientId || choices.has(choice.ingredientId)) throw new Error("invalid_linked_ingredient");
    choices.set(choice.ingredientId, choice.extraPortionPriceSatang);
  }
  if (input.includedIngredientId === null) {
    if (choices.size || input.extraPortions.length) throw new Error("included_ingredient_required");
    return { basePriceSatang: base, extraPriceSatang: 0, unitPriceSatang: base };
  }
  if (!choices.has(input.includedIngredientId)) throw new Error("included_ingredient_not_linked");
  const seen = new Set<string>();
  let extra = 0;
  for (const portion of input.extraPortions) {
    if (seen.has(portion.ingredientId) || !choices.has(portion.ingredientId) ||
        !Number.isSafeInteger(portion.quantity) || portion.quantity <= 0) throw new Error("invalid_extra_portion");
    seen.add(portion.ingredientId);
    const unit = choices.get(portion.ingredientId);
    if (!validMoney(unit)) throw new Error("extra_portion_price_unavailable");
    extra += unit * portion.quantity;
    if (!validMoney(extra) || !validMoney(base + extra)) throw new Error("price_overflow");
  }
  return { basePriceSatang: base, extraPriceSatang: extra, unitPriceSatang: base + extra };
}
