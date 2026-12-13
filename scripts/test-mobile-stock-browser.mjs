// Local-only browser component regression. No real auth, database or stock writes.
import assert from "node:assert/strict";
import { createServer } from "node:http";
import { mkdtemp, readFile, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { createRequire } from "node:module";
import { dirname, resolve } from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";
import { chromium, webkit, devices } from "playwright";

const root=resolve(dirname(fileURLToPath(import.meta.url)),"../apps/backoffice-web");
const requireApp=createRequire(resolve(root,"package.json"));
const requireVitest=createRequire(requireApp.resolve("vitest/package.json"));
const {build}=await import(pathToFileURL(resolve(dirname(requireVitest.resolve("vite/package.json")),"dist/node/index.js")).href);
const fixture=resolve(root,"tests/browser");
const out=await mkdtemp(resolve(tmpdir(),"cpipos-mobile-browser-"));
await build({root,configFile:false,esbuild:{jsx:"automatic"},resolve:{dedupe:["react","react-dom"],alias:[
 {find:"next/navigation",replacement:resolve(fixture,"mobile-stock-navigation-stub.ts")},
 {find:"@/components/printing/browser-print-agent",replacement:resolve(fixture,"mobile-stock-shell-stub.tsx")},
 {find:"@/components/pos-preview/pos-shell-sidebar",replacement:resolve(fixture,"mobile-stock-shell-stub.tsx")},
 {find:"@",replacement:resolve(root,"src")}
 ]},build:{outDir:out,emptyOutDir:true,rollupOptions:{input:resolve(fixture,"mobile-stock-fixture.html")}}});
const server=createServer(async(req,res)=>{
 try{
  const path=new URL(req.url,"http://localhost").pathname;
  const file=path.startsWith("/preview/pos")?resolve(out,"tests/browser/mobile-stock-fixture.html"):resolve(out,"."+path);
  if(!file.startsWith(out+"/")){res.writeHead(403).end();return;}
  const mime=file.endsWith(".js")?"application/javascript":file.endsWith(".css")?"text/css":"text/html";
  res.writeHead(200,{"Content-Type":mime});res.end(await readFile(file));
 }catch{res.writeHead(404).end();}
});
await new Promise((ok,reject)=>{server.once("error",reject);server.listen(4178,"127.0.0.1",ok);});
const base="http://127.0.0.1:4178",branch="00000000-0000-4000-8000-000000000011";
const count="/preview/pos/stock?view=mobile-count&branch_id="+branch;
const entry="/preview/pos/stock/count?branch_id="+branch;
const recoveryKey="cpipos:mobile-stock-pending:v1:00000000-0000-4000-8000-000000000001:"+branch;
async function visible(locator){await locator.waitFor({state:"visible",timeout:12000});}
async function hidden(locator){await locator.waitFor({state:"hidden",timeout:12000});}
async function exercise(engine,descriptor,label){
 const browser=await engine.launch({headless:true});
 try{
  const context=await browser.newContext({...descriptor,viewport:{width:392,height:740}});
  const page=await context.newPage();
  const errors=[];page.on("pageerror",e=>{errors.push(e.message);console.error("BROWSER_PAGE_ERROR",label,e.message);});
  page.on("console",m=>{if(m.type()==="error")console.error("BROWSER_CONSOLE_ERROR",label,m.text());});
  let balance=100,requests=[],movements=new Map(),loseResponse=false;
  await page.route("**/api/backoffice/rw-live-branch-stock/session",async route=>{
   const req=route.request(),payload=req.postDataJSON(),headers=req.headers();
   assert.equal(headers["x-rw-expected-actor"],"00000000-0000-4000-8000-000000000031");
   assert.equal(headers["x-rw-expected-tenant"],"00000000-0000-4000-8000-000000000001");
   assert.equal(payload.branchId,branch);
   requests.push(payload);
   if(!movements.has(payload.requestId)){balance+=payload.delta;movements.set(payload.requestId,balance);}
   const saved=movements.get(payload.requestId);
   if(loseResponse){loseResponse=false;await route.abort("failed");return;}
   await route.fulfill({json:{data:{movement_id:payload.requestId,quantity_after:saved},error:null}});
  });
  await page.goto(base+entry);
  await visible(page.getByRole("dialog"));
  await hidden(page.locator(".pos-viewport-guard"));
  await hidden(page.locator("[data-desktop-sidebar]"));
  await page.goto(base+count);
  const dialog=page.getByRole("dialog");
  await visible(dialog);
  const search=dialog.getByRole("searchbox");
  // Labels wrap quantity buttons, so locate the actual numeric input by inputmode.
  const qty=dialog.locator('input[inputmode="numeric"]');
  await search.fill("12345678");
  await visible(qty);
  await dialog.getByRole("button",{name:"− Subtract"}).click();
  await qty.fill("4");
  await dialog.getByRole("button",{name:"Confirm adjustment"}).click();
  await hidden(dialog);
  await visible(page.getByText("Stock recorded. Balance: 96"));
  await visible(page.getByRole("button",{name:"Scan next product"}));
  assert.equal(new URL(page.url()).pathname,"/preview/pos/stock");
  assert.equal(new URL(page.url()).searchParams.get("view"),"mobile-count");
  assert.equal(await page.evaluate(k=>sessionStorage.getItem(k),recoveryKey),null);
  await page.evaluate(()=>sessionStorage.setItem("fixture:balance","96"));
  await page.getByRole("button",{name:"Scan next product"}).click();
  await visible(dialog);
  assert.equal(await search.inputValue(),"");
  await search.fill("12345678");await visible(qty);
  await qty.fill("3");
  loseResponse=true;
  await dialog.getByRole("button",{name:"Confirm adjustment"}).click();
  await visible(dialog.getByText("Pending stock request"));
  const pending=JSON.parse(await page.evaluate(k=>sessionStorage.getItem(k),recoveryKey));
  assert.equal(pending.command.requestId,requests.at(-1).requestId);
  await page.reload();
  await visible(dialog.getByText("Pending stock request"));
  await dialog.getByRole("button",{name:"Retry same request"}).click();
  await hidden(dialog);
  assert.deepEqual(requests.at(-1),requests.at(-2));
  assert.equal(movements.size,2);assert.equal(balance,99);
  await visible(page.getByText("Stock recorded. Balance: 99"));
  await page.setViewportSize({width:740,height:392});
  await hidden(page.locator(".pos-viewport-guard"));
  await page.setViewportSize({width:844,height:390});
  await visible(page.getByRole("button",{name:"Open inventory (landscape)"}));
  await page.getByRole("button",{name:"Open inventory (landscape)"}).click();
  await visible(page.locator("[data-desktop-sidebar]"));
  await hidden(page.locator(".pos-viewport-guard"));
  await page.setViewportSize({width:392,height:740});
  await visible(page.locator(".pos-viewport-guard"));
  // Valid-looking query on a non-mobile route never bypasses guard.
  await page.goto(base+"/preview/pos/payment?view=mobile-count&branch_id="+branch);
  await visible(page.locator(".pos-viewport-guard"));
  await page.goto(base+count+"&actor=other");
  await page.evaluate(({key,value})=>sessionStorage.setItem(key,value),{key:recoveryKey,value:JSON.stringify(pending)});
  await page.reload();
  await visible(page.getByText("Pending recovery cannot be verified in this tab.",{exact:false}));
  assert.equal(await page.getByRole("button",{name:"Open stock count"}).isDisabled(),true);
  assert.equal(requests.length,3);
  assert.deepEqual(errors,[]);
  console.log("MOBILE_STOCK_BROWSER_PASS",label,"portrait 392x740 / landscape 740x392,844x390 / same-ID recovery / actor mismatch / desktop guard");
 }finally{await browser.close();}
}
try{
 await exercise(chromium,devices["Pixel 7"],"Chromium Android-like");
 await exercise(webkit,devices["iPhone 13"],"WebKit iOS-like");
}finally{await new Promise(ok=>server.close(ok));await rm(out,{recursive:true,force:true});}
