import { describe, expect, it } from "vitest";
import { authoritativeRestaurantQuote, parseRestaurantSaleChoice } from "../../src/lib/custom-restaurant/sale-choice";
const product = "00000000-0000-0000-0000-000000000001";
const noodle = "00000000-0000-0000-0000-000000000002";
const rice = "00000000-0000-0000-0000-000000000003";
const input = { productId: product, orderType: "dine_in", priceKind: "normal", includedIngredientId: noodle, extraPortions: [{ ingredientId: rice, quantity: 1 }] };
const linked = [
  { ingredientId: noodle, name: "noodle", extraPortionPriceSatang: 500, quantityPerItem: 1, revision: 1 },
  { ingredientId: rice, name: "rice", extraPortionPriceSatang: 700, quantityPerItem: 2, revision: 3 }
];
describe("CUSTOM restaurant server quote", () => {
  it("derives price and selected portion revision from server records, not client price", () => {
    const choice = parseRestaurantSaleChoice({ ...input, unitPriceSatang: 1 });
    const result = authoritativeRestaurantQuote({ choice, normalPriceSatang: 5000, specialPriceSatang: 6000, linked });
    expect(result.unitPriceSatang).toBe(5700);
    expect(result.portions).toEqual([
      { ingredientId: noodle, name: "noodle", portionCount: 1, recipeQuantityPerPortion: 1, extraPriceSatang: 500, configRevision: 1 },
      { ingredientId: rice, name: "rice", portionCount: 1, recipeQuantityPerPortion: 2, extraPriceSatang: 700, configRevision: 3 }
    ]);
    expect(authoritativeRestaurantQuote({ choice: { ...choice, priceKind: "special", extraPortions: [{ ingredientId: noodle, quantity: 1 }] }, normalPriceSatang: 5000, specialPriceSatang: 6000, linked }).unitPriceSatang).toBe(6500);
  });
  it("rejects invalid selection, quantity, external ingredient and missing price", () => {
    expect(() => parseRestaurantSaleChoice({ ...input, extraPortions: [{ ingredientId: noodle, quantity: 11 }] })).toThrow();
    expect(() => parseRestaurantSaleChoice({ ...input, orderType: "delivery_manual" })).toThrow();
    const choice = parseRestaurantSaleChoice(input);
    expect(() => authoritativeRestaurantQuote({ choice, normalPriceSatang: 5000, specialPriceSatang: null, linked: linked.slice(0, 1) })).toThrow();
    expect(() => authoritativeRestaurantQuote({ choice, normalPriceSatang: 5000, specialPriceSatang: null, linked: linked.map(row => ({ ...row, extraPortionPriceSatang: null })) })).toThrow();
  });
});
