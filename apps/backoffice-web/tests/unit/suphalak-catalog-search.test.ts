import { describe, expect, it } from "vitest";
import { buildSuphalakCatalogSearchIndex, isSuphalakCatalogSearchScope, searchSuphalakCatalog } from "../../src/lib/retail-wholesale/suphalak-catalog-search";

const products = [
  { id: "1", name: "น้ำปลา ตราปลา 1500 มล.", sku: "8850000000001", category: "เครื่องปรุง" },
  { id: "2", name: "น้ำปลา ตราปลา 500 มล.", sku: "8850000000002", category: "เครื่องปรุง" },
  { id: "3", name: "ถุงร้อน ตราช้าง 7×11", sku: "001234", category: "บรรจุภัณฑ์" },
  { id: "4", name: "ถุงร้อน ตราช้าง 10x15", sku: "01234", category: "บรรจุภัณฑ์" },
  { id: "5", name: "น้ำปลา", sku: "FISH-01", category: "เครื่องปรุง" },
  { id: "6", name: "น้ำปลา 500", sku: "FISH-02", category: "เครื่องปรุง" },
  { id: "7", name: "COFFEE 3 in 1", sku: "Coffee-01", category: "เครื่องดื่ม" },
  { id: "8", name: "ถุง 17x11", sku: "P-01", category: "บรรจุภัณฑ์" },
  { id: "9", name: "น้ำปลา 5000", sku: "FISH-03", category: "เครื่องปรุง" },
  { id: "10", name: "น้ำปลา 500.5", sku: "FISH-04", category: "เครื่องปรุง" },
];
const index = buildSuphalakCatalogSearchIndex(products);
const search = (query: string, rows = products) => searchSuphalakCatalog(rows, index, query);
const ids = (query: string) => search(query).items.map(p => p.id);

describe("Suphalak product-management search", () => {
  it("only enables the two verified branches of the exact tenant", () => {
    const tenant = "5abc8248-7218-43fa-8e93-a3c64b74b81e";
    for (const branch of ["deb0edfd-28eb-4e4f-ac2b-b31521818f71", "a0972f6d-204e-448d-afc1-535b3fdadf1c"]) {
      expect(isSuphalakCatalogSearchScope(tenant, branch)).toBe(true);
      expect(isSuphalakCatalogSearchScope("another-tenant", branch)).toBe(false);
    }
    expect(isSuphalakCatalogSearchScope(tenant, "other-branch")).toBe(false);
    expect(isSuphalakCatalogSearchScope(null, null)).toBe(false);
  });
  it("requires all words and accepts either word order", () => {
    expect(ids("ตราปลา น้ำปลา 500")).toEqual(["2"]);
    expect(ids("500 น้ำปลา")).toEqual(["2", "6"]);
    expect(ids("น้ำปลา ไม่มีคำนี้")).toEqual([]);
  });
  it("ranks exact names, then prefix matches, preserving ties", () => {
    expect(ids("น้ำปลา")[0]).toBe("5");
    expect(ids("น้ำปลา 500")).toEqual(["6", "2"]);
  });
  it("normalizes Thai numbers, case, spacing, and common dimension symbols", () => {
    expect(ids("ตราช้าง ๗ x ๑๑")).toEqual(["3"]);
    expect(ids("ถุงร้อน 7*11")).toEqual(["3"]);
    expect(ids("ถุงร้อน10×15")).toEqual(["4"]);
    expect(ids("  coffee   3 IN 1  ")).toEqual(["7"]);
  });
  it("does not confuse a numeric size with larger sizes or decimals", () => {
    expect(ids("น้ำปลา 500")).not.toContain("1");
    expect(ids("น้ำปลา 500")).not.toContain("9");
    expect(ids("น้ำปลา 500")).not.toContain("10");
    expect(ids("7x11")).toEqual(["3"]);
  });
  it("exact SKU takes precedence, preserving leading zeroes and punctuation", () => {
    expect(search("00 1234").exact?.id).toBe("3");
    expect(search("01234").items.map(p=>p.id)).toEqual(["4"]);
    expect(search("coffee-01").exact?.id).toBe("7");
    expect(search("fish01").exact).toBeNull();
    expect(search("FISH-0").items.map(p=>p.id)).toEqual(["5","6","9","10"]);
    expect(ids("000000002")).toEqual(["2"]);
  });
  it("does not auto-select an ambiguous exact SKU", () => {
    const rows = [products[2], { ...products[2], id: "duplicate" }];
    const result = searchSuphalakCatalog(rows, buildSuphalakCatalogSearchIndex(rows), "001234");
    expect(result.exact).toBeNull();
    expect(result.items).toEqual(rows);
  });
  it("honors category and advanced eligibility supplied by caller", () => {
    expect(ids("เครื่องปรุง 500")).toEqual(["2","6"]);
    expect(search("001234", products.filter(p => p.id !== "3")).exact).toBeNull();
    expect(search("น้ำปลา", [products[1]]).items).toEqual([products[1]]);
  });
  it("keeps empty query order and fails closed for punctuation and excessive query length", () => {
    expect(search(" ").items).toEqual(products);
    expect(ids("...")).toEqual([]);
    expect(ids("ก".repeat(161))).toEqual([]);
    expect(products.map(p=>p.id)).toEqual(["1","2","3","4","5","6","7","8","9","10"]);
  });
});
