// Isolated browser UAT of the actual controller and dialog; cart owner and
// catalog are simulated. No real session, API, inventory, or payment.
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
  stdin:{contents:`import React from "react"; import {createRoot} from "react-dom/client";
    import {PosGeneralSaleTableController} from "@/components/pos/pos-general-sale-table-controller";
    window.mountController=()=>createRoot(document.getElementById("mount")).render(React.createElement(PosGeneralSaleTableController,{lang:"th"}));`,
    resolveDir:path.join(root,"apps/backoffice-web"), loader:"tsx"},
  bundle:true,platform:"browser",format:"iife",outfile:bundle,
  tsconfig:path.join(root,"apps/backoffice-web/tsconfig.json"),
  define:{"process.env.NODE_ENV":'"production"'}
 });
 browser=await chromium.launch({...(process.env.CHROMIUM_PATH?{executablePath:process.env.CHROMIUM_PATH}:{}),headless:true,args:["--no-sandbox"]});
 const page=await browser.newPage({viewport:{width:1024,height:768}});
 let lookups=0;
 let scoped=true;
 await page.route("http://localhost:9015/**",async route=>{
  const url=new URL(route.request().url());
  if(url.pathname==="/"){
   await route.fulfill({contentType:"text/html",body:`<!doctype html><html><body>
    <div id="mount"></div><div class="posui-sales-topbar" data-pos-react-sales-mode="general_sale"></div>
    <main><div class="posui-product-grid-wrap"></div></main>
    <div data-testid="pos-grocery-bill-actions"><button data-testid="pos-suphalak-wholesale-scan">ยิงขายส่ง (G)</button><button><span>บิลพัก</span></button></div>
    <input id="unrelated" /></body></html>`});return;
  }
  if(url.pathname==="/api/pos/features"){
   await route.fulfill({json:{data:{features:{core_pos_sales:true,barcode_scanner_mode:true,suphalak_wholesale_checkout:scoped},
    sales_modes:{general_sale:true},tenant_id:scoped?"5abc8248-7218-43fa-8e93-a3c64b74b81e":"other",branch_id:"deb0edfd-28eb-4e4f-ac2b-b31521818f71",is_custom:true,retail_wholesale:true}}});return;
  }
  if(url.pathname!=="/api/pos/products/lookup"){await route.abort();return;}
  lookups++;
  assert.equal(url.searchParams.get("rw_price_mode"),"wholesale");
  assert.equal(url.searchParams.get("rw_scan_quote"),"1");
  const code=url.searchParams.get("sku");
  if(code==="999"){await route.fulfill({status:409,json:{error:{code:"rw_wholesale_price_missing"}}});return;}
  if(code==="001235") await new Promise(resolve=>setTimeout(resolve,250));
  await route.fulfill({json:{data:{product:{id:"p-"+code,sku:code,name:code==="00444"?"ขั้นต่ำ":"สินค้าไทย",
   category:"ทดสอบ",price:35,is_active:true,wholesale_unit_price:30,wholesale_minimum:code==="00444"?3:1}}}});
 });
 await page.goto("http://localhost:9015/");
 await page.addScriptTag({content:await readFile(bundle,"utf8")});
 await page.evaluate(()=>{
  window.mockCart=[];window.mockAdded=[];window.preview=[];
  const wholesale=document.querySelector('[data-testid="pos-suphalak-wholesale-scan"]');
  wholesale.addEventListener("click",()=>window.dispatchEvent(new Event("cpipos:suphalak-wholesale-open")));
  window.addEventListener("cpipos:general-sale-last-scanned",event=>window.preview.push(event.detail));
  window.addEventListener("cpipos:suphalak-wholesale-scan",event=>{
   const {requestId,product,quantity}=event.detail;
   const id=product.id+":rw-wholesale";
   const line=window.mockCart.find(row=>row.cart_line_id===id);
   const lineQuantity=(line?.quantity??0)+quantity;
   const status=lineQuantity<product.wholesale_minimum?"minimum":"added";
   if(status==="added"){
    window.mockAdded.push(event.detail);
    if(line)line.quantity=lineQuantity;
    else window.mockCart.push({cart_line_id:id,product_id:product.id,name:product.name,quantity:lineQuantity,price:product.wholesale_unit_price,notes:"ขายส่ง"});
    localStorage.setItem("pos_sales_cart_v012",JSON.stringify(window.mockCart));
    window.dispatchEvent(new Event("cpipos:pos-cart-mutated"));
   }
   window.dispatchEvent(new CustomEvent("cpipos:general-sale-add-product-result",{detail:{requestId,status,lineQuantity}}));
  });
  window.mountController();
 });
 const normal=page.locator('[data-pos-general-sale-scanner="1"] input[type=text]').first();
 await normal.waitFor();
 await normal.focus();
 // G prefix must not open dialog; a single G does, even on tablet/non-Windows.
 await normal.pressSequentially("G123",{delay:15});
 await page.waitForTimeout(220);
 assert.equal(await page.getByRole("dialog").count(),0);
 assert.equal(await normal.inputValue(),"G123");
 await normal.fill("");
 await normal.press("g");
 const dialog=page.getByRole("dialog",{name:"ยิงบาร์โค้ดขายส่ง"});
 await dialog.waitFor();
 const field=dialog.getByLabel("บาร์โค้ด / SKU");
 assert.equal(await field.evaluate(el=>document.activeElement===el),true);
 assert.equal(await dialog.locator("input").count(),1);
 assert.equal(await dialog.getByRole("button").count(),1);
 // Suffix-free scan, then late Enter: no duplicate; following scans add one each.
 await field.pressSequentially("001234",{delay:15});
 await dialog.getByText("สินค้าไทย · 1 × ฿30.00 = ฿30.00",{exact:true}).waitFor();
 await field.press("Enter");
 await field.fill("001234"); await field.press("Enter");
 await field.fill("001234"); await field.press("Tab");
 await dialog.getByText("สินค้าไทย · 3 × ฿30.00 = ฿90.00",{exact:true}).waitFor();
 assert.equal(lookups,3);
 assert.equal(await page.evaluate(()=>window.preview.length),3);
 assert.equal(await page.evaluate(()=>window.mockCart.length),1);
 assert.equal(await page.evaluate(()=>window.mockAdded.every(x=>x.quantity===1)),true);
 const table=page.locator('[data-pos-general-sale-cart-table="1"]');
 await table.getByText("001234",{exact:true}).waitFor();
 await table.getByText("฿90.00",{exact:true}).first().waitFor();
 // Rapid queue while the first request is delayed.
 for(const code of ["001235","001236","001235"]){await field.fill(code);await field.press("Enter");}
 await page.waitForFunction(()=>window.mockAdded.length===6);
 assert.equal(lookups,6);
 assert.equal(await page.evaluate(()=>window.mockCart.find(x=>x.product_id==="p-001235").quantity),2);
 // Missing price must never add.
 await field.fill("999");await field.press("Enter");
 await dialog.getByText("สินค้านี้ไม่มีราคาขายส่งที่ใช้ได้",{exact:true}).waitFor();
 assert.equal(await page.evaluate(()=>window.mockAdded.length),6);
 // Configured minimum: accumulate uncommitted scans, commit once at minimum,
 // then increment by one; do not silently discard an incomplete item.
 for(let i=0;i<2;i++){await field.fill("00444");await field.press("Enter");}
 await dialog.getByText("ขั้นต่ำ · ยิงแล้ว 2/3 ชิ้น (ยังไม่ลงบิล)",{exact:true}).waitFor();
 assert.equal(await page.evaluate(()=>window.mockCart.some(x=>x.product_id==="p-00444")),false);
 await dialog.getByRole("button",{name:"ปิด",exact:true}).click();
 await dialog.getByRole("button",{name:"ละทิ้งรายการไม่ถึงขั้นต่ำและปิด",exact:true}).waitFor();
 await field.fill("00444");await field.press("Enter");
 await dialog.getByText("ขั้นต่ำ · 3 × ฿30.00 = ฿90.00",{exact:true}).waitFor();
 await field.fill("00444");await field.press("Enter");
 await dialog.getByText("ขั้นต่ำ · 4 × ฿30.00 = ฿120.00",{exact:true}).waitFor();
 assert.equal(await page.evaluate(()=>window.mockAdded.at(-2).quantity),3);
 assert.equal(await page.evaluate(()=>window.mockAdded.at(-1).quantity),1);
 await dialog.getByRole("button",{name:"ปิด",exact:true}).click();
 await dialog.waitFor({state:"detached"});
 assert.equal(await normal.evaluate(el=>document.activeElement===el),true);
 // Unrelated editable fields and disabled wholesale button are not hijacked.
 await page.locator("#unrelated").press("g");
 assert.equal(await page.locator("#unrelated").inputValue(),"g");
 assert.equal(await page.getByRole("dialog").count(),0);
 await page.getByTestId("pos-suphalak-wholesale-scan").evaluate(el=>el.disabled=true);
 await normal.focus();await normal.press("g");await page.waitForTimeout(240);
 assert.equal(await page.getByRole("dialog").count(),0);
 // A different tenant cannot open this popup even if the test DOM has a button.
 scoped=false;
 await page.reload();
 await page.addScriptTag({content:await readFile(bundle,"utf8")});
 await page.evaluate(()=>{
   document.querySelector('[data-testid="pos-suphalak-wholesale-scan"]').addEventListener("click",()=>window.dispatchEvent(new Event("cpipos:suphalak-wholesale-open")));
   window.mountController();
 });
 await normal.waitFor();
 await normal.focus();await normal.press("g");await page.waitForTimeout(240);
 await page.getByTestId("pos-suphalak-wholesale-scan").click();
 assert.equal(await page.getByRole("dialog").count(),0);
 assert.equal(lookups,11);
 console.log("PASS: real controller G shortcut/focus/guard, auto scan, suffix dedup, rapid queue, same-SKU quantity, table total, missing price, configured minimum, close; mocked cart and API.");
} finally {await browser?.close();await rm(tmp,{recursive:true,force:true});}
