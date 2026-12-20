import test from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { runInNewContext } from "node:vm";

const editor = readFileSync("apps/backoffice-web/src/components/pos-preview/pos118-ingredient-price-editor.tsx", "utf8");
const stock = readFileSync("apps/backoffice-web/src/app/preview/pos/stock/page.tsx", "utf8");
const helper = editor.slice(editor.indexOf("const PRICE_REQUEST_TIMEOUT_MS"), editor.indexOf("export function Pos118IngredientPriceEditor"))
  .replace("url: string, init: RequestInit, controller: AbortController", "url, init, controller")
  .replace("const body: PriceResponse", "const body");
function setup(fetch) {
  let timeout, cleared = 0;
  const request = runInNewContext(helper + "\nrequestPrice", {
    fetch,
    setTimeout(fn, ms) { assert.equal(ms, 8000); timeout = fn; return 1; },
    clearTimeout() { cleared += 1; },
  });
  return { request, expire: () => timeout(), cleared: () => cleared };
}

test("manager price requests bound fetch and response body, clean up timers, no automatic retries", { timeout: 2000 }, async () => {
  let calls = 0, bodyReadStarted;
  const started = new Promise(resolve => { bodyReadStarted = resolve; });
  const fixture = setup(async (_url, init) => {
    calls++;
    assert.equal(init.credentials, "include");
    return { ok: true, json: () => new Promise((_resolve, reject) => {
      init.signal.addEventListener("abort", () => reject(new Error("aborted")), { once: true });
      bodyReadStarted();
    }) };
  });
  const controller = new AbortController();
  const pending = fixture.request("/test", { method: "POST" }, controller);
  await started;
  fixture.expire();
  await assert.rejects(pending, /aborted/);
  assert.equal(calls, 1);
  assert.equal(fixture.cleared(), 1);
});
test("successful read returns server value and clears timeout", async () => {
  const fixture = setup(async () => ({ ok: true, json: async () => ({ data: { price_satang: 500 } }) }));
  const result = await fixture.request("/test", {}, new AbortController());
  assert.equal(result.body.data.price_satang, 500);
  assert.equal(fixture.cleared(), 1);
});
test("unknown save outcome requires fresh read; stale requests ignored; only exact manager station renders editor", () => {
  assert.match(editor, /if \(status !== "ready" \|\| busy \|\| saveLock.current\) return/);
  assert.match(editor, /if \(generation.current !== current\) return/);
  assert.match(editor, /if \(body.data\?\.price_satang !== priceSatang\)/);
  assert.match(editor, /setStatus\("check"\);\s*setMessage\("ยังไม่ยืนยันผลการบันทึก/);
  assert.match(editor, /setReload\(\(n\) => n \+ 1\)/);
  assert.match(stock, /scope.session.device_id==="03af6b52-18e3-4a55-a480-8d10ba51d354" && \["owner","manager"\].includes\(scope.session.role\)/);
});
