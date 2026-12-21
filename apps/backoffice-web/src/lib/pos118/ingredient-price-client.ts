import { type Pos118IngredientPriceAccess, readPos118PriceResult } from "./ingredient-price-editor-model";

const route = "/api/pos/pos118-ingredient-prices";
async function priceRequest(url: string, init: RequestInit): Promise<number | null> {
  const res = await fetch(url, { ...init, credentials: "same-origin", cache: "no-store" });
  if (!res.ok) throw new Error("ingredient_price_request_failed");
  const payload = await res.json();
  if (payload?.error !== null || !payload?.data || !Object.hasOwn(payload.data, "price_satang")) {
    throw new Error("ingredient_price_response_invalid");
  }
  return readPos118PriceResult(payload.data.price_satang);
}
export const pos118IngredientPriceAccess: Pos118IngredientPriceAccess = {
  read: (id, signal) => priceRequest(route + "?id=" + encodeURIComponent(id), { signal }),
  save: (id, priceSatang, signal) => priceRequest(route, {
    method: "POST", signal, headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ id, price_satang: priceSatang })
  })
};
