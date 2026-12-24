// Synthetic fixtures only; never writes to production or configures rates.
import test from "node:test";
import assert from "node:assert/strict";
import {
  quoteIngredientPortions as quote,
  verifyIngredientPortionUnitPrice as verify,
} from "../../apps/backoffice-web/src/lib/pos/pos118-ingredient-portions.ts";

const catalog = [
  ["round", 500], ["flat", 1000], ["glass", 1500], ["instant", null],
  ["small", 0], ["white", 700], ["wide", 800],
].map(([ingredientId, extraPriceSatang]) => ({
  ingredientId, quantityPerPortionMilliUnits: 1000, extraPriceSatang,
}));
const input = (overrides = {}) => ({
  basePriceSatang: 7000,
  itemQuantity: 1,
  primaryIngredientId: "flat",
  selections: [{ ingredientId: "flat", portions: 1 }],
  catalog,
  ...overrides,
});
const selection = (ingredientId, portions) => ({ ingredientId, portions });

test("first portion included at both regular and special base prices", () => {
  for (const basePriceSatang of [6000, 7000]) {
    const result = quote(input({basePriceSatang}));
    assert.equal(result.unitPriceSatang, basePriceSatang);
    assert.equal(result.surchargeSatang, 0);
    assert.equal(result.portions.length, 1);
    assert.equal(result.portions[0].stockQuantityMilliUnits, 1000);
  }
});

test("Fo Yum special 70 plus one extra flat portion at configured 10 = 80", () => {
  const result = verify(input({selections: [selection("flat", 2)]}), 8000);
  assert.equal(result.unitPriceSatang, 8000);
  assert.equal(result.portions[0].extraPortions, 1);
  assert.equal(result.portions[0].stockQuantityMilliUnits, 2000);
});

test("independently configured rates; round and glass extras use their own price", () => {
  for (const [primary, expected] of [["round", 7500], ["glass", 8500]]) {
    const result = quote(input({primaryIngredientId: primary, selections: [selection(primary, 2)]}));
    assert.equal(result.unitPriceSatang, expected);
  }
});

test("mixed noodles charge only extras; primary choice explicit and independent of ordering", () => {
  const result = quote(input({selections: [selection("round", 2), selection("flat", 2)]}));
  assert.equal(result.unitPriceSatang, 9000);
  assert.deepEqual(result.portions.map(p => [p.ingredientId, p.includedPortions, p.stockQuantityMilliUnits]),
    [["round", 0, 2000], ["flat", 1, 2000]]);
});

test("order quantity multiplies price and selected-only stock requirements", () => {
  const result = quote(input({itemQuantity: 3, selections: [selection("flat", 2), selection("white", 1)]}));
  assert.equal(result.unitPriceSatang, 8700);
  assert.equal(result.lineTotalSatang, 26100);
  assert.deepEqual(result.portions.map(p => [p.ingredientId, p.stockQuantityMilliUnits]),
    [["flat", 6000], ["white", 3000]]);
});

test("only selected wide noodle stock used, no deductions for six unselected noodles", () => {
  const result = quote(input({primaryIngredientId: "wide", selections: [selection("wide", 1)]}));
  assert.deepEqual(result.portions.map(p => [p.ingredientId, p.stockQuantityMilliUnits]), [["wide", 1000]]);
});

test("unconfigured rate allows one included portion but rejects extra portions", () => {
  const item = input({primaryIngredientId: "instant", selections: [selection("instant", 1)]});
  assert.equal(quote(item).unitPriceSatang, 7000);
  assert.throws(() => quote({...item, selections: [selection("instant", 2)]}), /EXTRA_PRICE_NOT_CONFIGURED/);
  assert.throws(() => quote(input({selections: [selection("flat", 1), selection("instant", 1)]})), /EXTRA_PRICE_NOT_CONFIGURED/);
});

test("intentional configured zero is distinct from an unset rate", () => {
  const result = quote(input({primaryIngredientId: "small", selections: [selection("small", 2)]}));
  assert.equal(result.unitPriceSatang, 7000);
  assert.equal(result.portions[0].stockQuantityMilliUnits, 2000);
});

test("does not assume 10: changed authorized catalog changes newly quoted price", () => {
  const changed = catalog.map(c => c.ingredientId === "flat" ? {...c, extraPriceSatang: 1250} : c);
  const old = quote(input({selections: [selection("flat", 2)]}));
  const next = quote(input({selections: [selection("flat", 2)], catalog: changed}));
  assert.equal(old.unitPriceSatang, 8000);
  assert.equal(next.unitPriceSatang, 8250);
  assert.equal(old.portions[0].extraPriceSatang, 1000);
});

test("unknown, duplicate, empty, and unselected primary choices rejected", () => {
  assert.throws(() => quote(input({selections: [selection("foreign-ingredient", 1)]})), /INGREDIENT_NOT_LINKED/);
  assert.throws(() => quote(input({selections: [selection("flat", 1), selection("flat", 1)]})), /DUPLICATE_SELECTED_INGREDIENT/);
  assert.throws(() => quote(input({selections: []})), /PRIMARY_INGREDIENT_NOT_SELECTED/);
  assert.throws(() => quote(input({primaryIngredientId: "white"})), /PRIMARY_INGREDIENT_NOT_SELECTED/);
  assert.throws(() => quote(input({primaryIngredientId: ""})), /INVALID_INGREDIENT_ID/);
});

test("product-linked catalog is allowlist; another product or branch ingredient cannot be selected", () => {
  assert.throws(() => quote(input({catalog: catalog.filter(c => c.ingredientId !== "flat")})), /INGREDIENT_NOT_LINKED/);
  assert.throws(() => quote(input({catalog: [...catalog, catalog[0]]})), /DUPLICATE_CATALOG_INGREDIENT/);
});

test("zero, negative, fractional, nonnumeric and infinite quantities fail closed", () => {
  for (const bad of [0, -1, 0.5, NaN, Infinity, "2", null, undefined]) {
    assert.throws(() => quote(input({selections: [selection("flat", bad)]})));
    assert.throws(() => quote(input({itemQuantity: bad})));
  }
});

test("negative, fractional, nonnumeric, undefined and unsafe catalog prices are rejected", () => {
  for (const bad of [-1, .5, NaN, Infinity, "1000", undefined, Number.MAX_SAFE_INTEGER + 1]) {
    assert.throws(() => quote(input({catalog: catalog.map(c => c.ingredientId === "flat" ? {...c, extraPriceSatang: bad} : c)})));
    assert.throws(() => quote(input({basePriceSatang: bad})));
  }
});

test("invalid recipe quantities and arithmetic overflow are rejected", () => {
  assert.throws(() => quote(input({catalog: catalog.map(c => ({...c, quantityPerPortionMilliUnits: 0}))})));
  assert.throws(() => quote(input({itemQuantity: Number.MAX_SAFE_INTEGER})));
  assert.throws(() => quote(input({selections: [selection("flat", Number.MAX_SAFE_INTEGER)]})));
});

test("cashier price claim cannot override authoritative amount", () => {
  const item = input({selections: [selection("flat", 2)]});
  for (const claimed of [0, 7000, 7999, 8001, 9000, "8000"]) {
    assert.throws(() => verify(item, claimed));
  }
  assert.equal(verify(item, 8000).unitPriceSatang, 8000);
});

test("recipe quantity per portion uses configured amount, not an assumed hardcoded gram", () => {
  const result = quote(input({catalog: catalog.map(c => c.ingredientId === "flat" ?
    {...c, quantityPerPortionMilliUnits: 1750} : c), selections: [selection("flat", 2)]}));
  assert.equal(result.portions[0].stockQuantityMilliUnits, 3500);
});

test("reported two-line cart: Tom Yum special white 70 + Fo Yum special flat x2 80 = 150", () => {
  const tomYum = quote(input({primaryIngredientId: "white", selections: [selection("white", 1)]}));
  const foYum = verify(input({selections: [selection("flat", 2)]}), 8000);
  assert.equal(tomYum.lineTotalSatang + foYum.lineTotalSatang, 15000);
  assert.deepEqual(tomYum.portions.map(p => [p.ingredientId, p.stockQuantityMilliUnits]), [["white", 1000]]);
  assert.deepEqual(foYum.portions.map(p => [p.ingredientId, p.stockQuantityMilliUnits]), [["flat", 2000]]);
});
