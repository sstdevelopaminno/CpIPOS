import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";

const source = name => readFileSync(new URL("../../apps/backoffice-web/src/components/pos-preview/" + name + ".tsx", import.meta.url), "utf8");
const add = source("add-product-popup-button");
const edit = source("edit-product-popup-button");
const notice = source("product-save-success-notice");

for (const [name, code, marker, endMarker, apiAction] of [
  ["create", add, "async function submitProduct()", "async function submitIngredientRestock()", "create_product_with_stock_setup"],
  ["edit", edit, "async function saveProduct()", "  return (\n    <>", "update_product_with_stock_setup"]
]) {
  test(name + ": close only after confirmed save, retain errors, and refresh once", () => {
    const start = code.indexOf(marker);
    const end = code.indexOf(endMarker, start);
    assert.ok(start >= 0 && end > start);
    const save = code.slice(start, end);
    assert.match(save, new RegExp('action: "' + apiAction + '"'));
    const check = save.indexOf("if (!response.ok || body.error)");
    const close = save.indexOf("setOpen(false);");
    const feedback = save.indexOf("setProductSavedMessage(");
    const refresh = save.indexOf("router.refresh();");
    const failure = save.indexOf("} catch (error)");
    assert.ok(check >= 0 && check < close && close < feedback && feedback < refresh && refresh < failure);
    assert.match(save.slice(check, close), /throw new Error/);
    assert.match(save.slice(failure), /setErrorText/);
    assert.match(save.slice(failure), /finally\s*\{\s*setSaving\(false\)/);
    assert.doesNotMatch(save.slice(failure), /setOpen\(false\)|router\.refresh\(\)/);
    assert.equal((save.match(/router\.refresh\(\)/g) || []).length, 1);
    assert.match(code, /<ProductSaveSuccessNotice message=\{productSavedMessage\} clearMessage=\{setProductSavedMessage\} \/>\s*\{open \?/);
    assert.match(code, /document\.body\.style\.overflow = previousOverflow/);
  });
}

test("success feedback is non-blocking, outside the form, and automatically clears", () => {
  assert.match(notice, /role="status"/);
  assert.match(notice, /pointer-events-none/);
  assert.match(notice, /createPortal\(/);
  assert.match(notice, /document\.body/);
  assert.match(notice, /setTimeout\(\(\) => clearMessage\(""\), 3000\)/);
  assert.match(notice, /return \(\) => window\.clearTimeout\(timer\)/);
});

test("ingredient restock and bulk import retain their original explicit success notifications", () => {
  const other = add.slice(add.indexOf("async function submitIngredientRestock()"), add.indexOf("  return (\n    <>"));
  assert.match(other, /showNotice\(th \? "เติมสต๊อกเรียบร้อยแล้ว"/);
  assert.match(other, /Imported \$\{successCount\} products/);
  assert.match(other, /Imported \$\{successCount\} ingredients/);
  assert.doesNotMatch(other, /setOpen\(false\)|setProductSavedMessage\(/);
  assert.match(add, /\{noticeOpen \? \(/);
});
