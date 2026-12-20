import test from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { stripTypeScriptTypes } from "node:module";
import { runInNewContext } from "node:vm";
const read = path => readFileSync(new URL("../../" + path, import.meta.url), "utf8");
const root = "apps/backoffice-web/src/";
const orientation = stripTypeScriptTypes(read(root + "lib/hua-pos-orientation.ts")).replace(/export /g, "");
const media = stripTypeScriptTypes(read(root + "lib/pos/pos118-cart-media.ts")).replace(/^import .*\n/, "").replace(/export /g, "");
const { pos118CartMediaKey, pos118CartMediaUrls, POS118_CART_MEDIA_LIMIT, HUA_ORIENTATION_TENANT, HUA_ORIENTATION_BRANCH } =
  runInNewContext(orientation + "\n" + media + "\n;({pos118CartMediaKey,pos118CartMediaUrls,POS118_CART_MEDIA_LIMIT,HUA_ORIENTATION_TENANT,HUA_ORIENTATION_BRANCH})", { URL });
const id = n => "00000000-0000-0000-0000-" + String(n).padStart(12,"0");
const item = n => ({product_id: id(n)});
const url = n => `https://deejlitaivfnsbwqdugy.supabase.co/storage/v1/object/public/product-media/${HUA_ORIENTATION_TENANT}/${HUA_ORIENTATION_BRANCH}/${id(n)}/v-thumb.webp`;
const response = images => ({data:{tenant_id:HUA_ORIENTATION_TENANT,branch_id:HUA_ORIENTATION_BRANCH,images}});
test("disabled/non-target and empty cart do not request an unfiltered list",()=>{
  assert.equal(pos118CartMediaKey(false,[item(1)]),"");
  assert.equal(pos118CartMediaKey(true,[]),"");
  assert.equal(pos118CartMediaKey(true,[{product_id:"a,evil"}]),"");
});
test("deduplicated stable key for repeated portions and a bounded GET",()=>{
  assert.equal(pos118CartMediaKey(true,[item(2),item(1),item(2)]),id(1)+","+id(2));
  const key=pos118CartMediaKey(true,Array.from({length:600},(_,i)=>item(i)));
  assert.equal(key.split(",").length,POS118_CART_MEDIA_LIMIT);
  assert.ok(encodeURIComponent(key).length<4000);
});
test("only requested products within exact authenticated response and public storage path",()=>{
  const key=id(1);
  assert.equal(pos118CartMediaUrls(key,response({[id(1)]:{thumbnail_url:url(1)},[id(2)]:{thumbnail_url:url(2)}}))[id(1)],url(1));
  assert.equal(Object.keys(pos118CartMediaUrls(key,response({[id(2)]:{thumbnail_url:url(2)}}))).length,0);
  for(const bad of [url(2),url(1).replace("https:","http:"),url(1).replace("deejlitaivfnsbwqdugy.supabase.co","evil.invalid"),url(1)+"?secret=x","javascript:alert(1)"]){
    assert.equal(Object.keys(pos118CartMediaUrls(key,response({[id(1)]:{thumbnail_url:bad}}))).length,0);
  }
  const wrong=response({[id(1)]:{thumbnail_url:url(1)}}); wrong.data.branch_id="other";
  assert.equal(Object.keys(pos118CartMediaUrls(key,wrong)).length,0);
  assert.equal(Object.keys(pos118CartMediaUrls(key,null)).length,0);
});
test("single presentation hook, authenticated scope, time bound and error fallback; unchanged legacy path",()=>{
  const sales=read(root+"components/pos/pos-sales-module.tsx");
  const orientation=read(root+"components/pos-preview/hua-pos-orientation.tsx");
  const ui=read(root+"components/pos/pos118-cart-media.tsx");
  assert.match(orientation,/Pos118PresentationContext\.Provider value=\{isPos118HuaUiScope\(scopeKey\)\}/);
  assert.match(sales,/pos118CartMediaEnabled = pos118UiEnabled && !retailWholesale && !opticalRetailActive/);
  assert.match(sales,/devicePolicy\?\.id === "03af6b52-18e3-4a55-a480-8d10ba51d354" && devicePolicy\.status === "active"/);
  assert.equal((sales.match(/usePos118CartMedia\(pos118CartMediaEnabled, cart\)/g)||[]).length,1);
  assert.match(sales,/pos118CartMediaEnabled \? <Pos118CartThumbnail.*: item\.name\.slice\(0, 1\)\.toUpperCase\(\)/);
  assert.match(ui,/if \(!key\) return/);
  assert.match(ui,/credentials: "include", signal: controller.signal/);
  assert.match(ui,/const TIMEOUT_MS = 3000/);
  assert.match(ui,/controller.abort\(\)/);
  assert.match(ui,/failedUrl/);
  assert.doesNotMatch(ui,/method: "POST"|\/api\/pos\/payments|\/reprint|localStorage|setInterval/);
});
