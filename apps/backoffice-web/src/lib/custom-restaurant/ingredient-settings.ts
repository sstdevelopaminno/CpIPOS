export const RESTAURANT_THUMBNAIL_LIMIT = 131072;
export const RESTAURANT_INGREDIENT_MEDIA_BUCKET = "custom-restaurant-ingredient-media";

function nonnegativeInteger(value: unknown, max: number): number {
  if (typeof value !== "string" || !/^\d{1,10}$/.test(value)) throw new Error("invalid_integer");
  const parsed = Number(value);
  if (!Number.isSafeInteger(parsed) || parsed < 0 || parsed > max) throw new Error("invalid_integer");
  return parsed;
}

/** Empty extra price is unconfigured; zero is an explicit free extra. */
export function parseIngredientSettings(input: {
  ingredientId: unknown; expectedRevision: unknown; isChoice: unknown;
  extraPriceSatang: unknown; sortOrder: unknown; removeImage: unknown;
}) {
  if (typeof input.ingredientId !== "string" || !/^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i.test(input.ingredientId)) throw new Error("invalid_ingredient");
  if (input.isChoice !== "true" && input.isChoice !== "false") throw new Error("invalid_choice");
  if (input.removeImage !== "true" && input.removeImage !== "false") throw new Error("invalid_image_action");
  return {
    ingredientId: input.ingredientId,
    expectedRevision: nonnegativeInteger(input.expectedRevision, 2147483646),
    isChoice: input.isChoice === "true",
    extraPriceSatang: input.extraPriceSatang === "" ? null : nonnegativeInteger(input.extraPriceSatang, 99999999),
    sortOrder: nonnegativeInteger(input.sortOrder, 99999),
    removeImage: input.removeImage === "true",
  };
}

export function detectRestaurantThumbnail(bytes: Uint8Array): { extension: string; mime: string } | null {
  if (bytes.length < 8 || bytes.length > RESTAURANT_THUMBNAIL_LIMIT) return null;
  const ascii = (start: number, length: number) => String.fromCharCode(...bytes.subarray(start, start + length));
  if (bytes.length >= 12 && ascii(0, 4) === "RIFF" && ascii(8, 4) === "WEBP") return { extension: "webp", mime: "image/webp" };
  if (bytes[0] === 255 && bytes[1] === 216 && bytes[2] === 255) return { extension: "jpg", mime: "image/jpeg" };
  if ([137,80,78,71,13,10,26,10].every((value, index) => bytes[index] === value)) return { extension: "png", mime: "image/png" };
  return null;
}
