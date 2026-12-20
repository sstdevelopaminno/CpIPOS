// Isolated browser UAT. No real tenant, session, API requests, or payments.
import { chromium } from "playwright";
import assert from "node:assert/strict";
import { createRequire } from "node:module";
import { fileURLToPath } from "node:url";
import { mkdtemp, readFile, rm } from "node:fs/promises";
import os from "node:os";
import path from "node:path";
const root=fileURLToPath(new URL("../../",import.meta.url));
const require=createRequire(path.join(root,"apps/backoffice-web/package.json"));
const viteRequire=createRequire(require.resolve("vite/package.json"));
const esbuild=viteRequire("esbuild");
const tmp=await mkdtemp(path.join(os.tmpdir(),"suphalak-dialog-"));
let browser;
try {
 const bundle=path.join(tmp,"dialog.js");
 await esbuild.build({
  entryPoints:[path.join(root,"apps/backoffice-web/src/components/pos/suphalak-wholesale-scan-dialog.ts")],
  bundle:true,platform:"browser",format:"iife",globalName:"SuphalakDialog",outfile:bundle,
  tsconfig:path.join(root,"apps/backoffice-web/tsconfig.json")
 });
 browser=await chromium.launch({...(process.env.CHROMIUM_PATH?{executablePath:process.env.CHROMIUM_PATH}:{}),headless:true,args:["--no-sandbox"]});
 const page=await browser.newPage({viewport:{width:1024,height:768}});
 let lookups=0;
 await page.route("http://localhost:9015/**",async route=>{
  const url=new URL(route.request().url());
  if(url.pathname==="/"){
   await route.fulfill({contentType:"text/html",body:"<!doctype html><html><body><main>Counter</main></body></html>"});return;
  }
  if(url.pathname!=="/api/pos/products/lookup"){await route.abort();return;}
  lookups++;
  assert.equal(url.searchParams.get("rw_price_mode"),"wholesale");
  const code=url.searchParams.get("sku");
  if(code==="999"){await route.fulfill({status:409,contentType:"application/json",body:JSON.stringify({error:{code:"rw_wholesale_price_missing"}})});return;}
  if(code==="001235") await new Promise(resolve=>setTimeout(resolve,200));
  await route.fulfill({contentType:"application/json",body:JSON.stringify({data:{product:{id:"p-test",sku:code,name:"สินค้าไทย",price:35,is_active:true,wholesale_unit_price:30,wholesale_minimum:1}}})});
 });
 await page.goto("http://localhost:9015/");
 await page.addScriptTag({content:await readFile(bundle,"utf8")});
 await page.evaluate(()=>{
  window.mockAdded=[];
  window.addEventListener("cpipos:suphalak-wholesale-scan",event=>{
   window.mockAdded.push(event.detail);
   window.dispatchEvent(new CustomEvent("cpipos:general-sale-add-product-result",{detail:{requestId:event.detail.requestId,status:"added"}}));
  });
  window.closedDialog=false;
  window.SuphalakDialog.openSuphalakWholesaleScanDialog({th:true,authorized:()=>true,onClose:()=>{window.closedDialog=true;}});
 });
 const dialog=page.getByRole("dialog",{name:"ยิงบาร์โค้ดขายส่ง"});
 await dialog.waitFor();
 await dialog.getByLabel("จำนวน").fill("2");
 await dialog.getByLabel("บาร์โค้ด / SKU").fill("001234");
 await dialog.getByLabel("บาร์โค้ด / SKU").press("Enter");
 await dialog.getByRole("status").getByText("สินค้าไทย · 2 × ฿30.00 = ฿60.00").waitFor();
 assert.equal(await page.evaluate(()=>window.mockAdded.length),1);
 assert.equal(await page.evaluate(()=>window.mockAdded[0].quantity),2);
 await dialog.getByLabel("บาร์โค้ด / SKU").fill("999");
 await dialog.getByLabel("บาร์โค้ด / SKU").press("Enter");
 await dialog.getByRole("status").getByText("สินค้านี้ไม่มีราคาขายส่งที่ใช้ได้").waitFor();
 assert.equal(await page.evaluate(()=>window.mockAdded.length),1);
 assert.equal(lookups,2);
 // Rapid successive HID entries must not silently disappear during lookup.
 for(const barcode of ["001235","001236","001237"]) {
  await dialog.getByLabel("บาร์โค้ด / SKU").fill(barcode);
  await dialog.getByLabel("บาร์โค้ด / SKU").press("Enter");
 }
 await page.waitForFunction(()=>window.mockAdded.length===4);
 assert.equal(lookups,5);
 await dialog.getByRole("button",{name:"ปิด",exact:true}).click();
 assert.equal(await page.evaluate(()=>window.closedDialog),true);
 assert.equal(await page.getByRole("dialog").count(),0);
 console.log("PASS: wholesale dialog opens, SKU and quantity, exact quote and add, missing price rejected, close restores caller; no live API.");
} finally {await browser?.close();await rm(tmp,{recursive:true,force:true});}
