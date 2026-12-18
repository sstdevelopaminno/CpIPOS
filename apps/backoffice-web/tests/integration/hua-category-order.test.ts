import { describe, expect, it } from "vitest";
import { huaCategoryOrderKey, parseHuaCategoryScope, moveCategory, orderedCategories } from "../../src/components/pos/hua-category-order";

const tenant = "81c69db0-930a-4312-9319-80fcf61b4449";
const first = "46b17f9d-af09-4a2c-ab0c-578277b92476";
const second = "98845064-c288-42ad-bf7c-80185e40c90b";
const categories = ["ก๋วยเตี๋ยวน้ำ", "ก๋วยเตี๋ยวแห้ง", "เกาเหลา", "น้ำดื่ม"];
describe("Hua POS category ordering", () => {
  it("isolates local order by authenticated tenant and branch", () => {
    expect(huaCategoryOrderKey(tenant, first)).not.toBe(huaCategoryOrderKey(tenant, second));
    expect(huaCategoryOrderKey(tenant, second)).toContain(second);
    expect(huaCategoryOrderKey("other", second)).toBeNull();
    expect(huaCategoryOrderKey(tenant, "other")).toBeNull();
    expect(huaCategoryOrderKey(null, null)).toBeNull();
  });
  it("fails closed for missing, foreign and malformed sales scope", () => {
    expect(parseHuaCategoryScope(null)).toBeNull();
    expect(parseHuaCategoryScope("other:" + first)).toBeNull();
    expect(parseHuaCategoryScope(tenant + ":other")).toBeNull();
    expect(parseHuaCategoryScope(tenant + ":" + first + ":extra")).toBeNull();
    expect(parseHuaCategoryScope(tenant + ":" + second)).toEqual({ tenantId: tenant, branchId: second });
  });
  it("moves categories up and down without changing the source", () => {
    const moved = moveCategory(categories, "น้ำดื่ม", -1);
    expect(moved).toEqual(["ก๋วยเตี๋ยวน้ำ", "ก๋วยเตี๋ยวแห้ง", "น้ำดื่ม", "เกาเหลา"]);
    expect(moveCategory(moved, "น้ำดื่ม", 1)).toEqual(categories);
    expect(moveCategory(categories, categories[0], -1)).toEqual(categories);
    expect(moveCategory(categories, "unknown", 1)).toEqual(categories);
  });
  it("keeps existing order, drops deleted categories and appends newly added ones", () => {
    expect(orderedCategories(categories, ["น้ำดื่ม", "deleted", "น้ำดื่ม", "เกาเหลา"])).toEqual(["น้ำดื่ม", "เกาเหลา", "ก๋วยเตี๋ยวน้ำ", "ก๋วยเตี๋ยวแห้ง"]);
    expect(orderedCategories(categories, [])).toEqual(categories);
  });
});
