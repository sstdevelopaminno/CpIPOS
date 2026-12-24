// Synthetic print-worker regression; no physical printer, network or database calls.
// Run with Node >=22: node --experimental-strip-types scripts/qa/windows-print-guard-mock.mjs
import assert from "node:assert/strict";
import { mkdtempSync, readFileSync, writeFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";

const root = fileURLToPath(new URL("../../", import.meta.url));
const scratch = mkdtempSync(join(tmpdir(), "cpipos-print-guard-"));
try {
  const paths = [
    "windows-agent-request", "windows-spool-ack-recovery", "rw-checkout-print-progress",
    "windows-bridge-readiness", "rw-thermal-layout", "windows-thermal-profile",
    "windows-local-printer-test", "windows-native-print-agent"
  ];
  for (const name of paths) {
    const path = name === "windows-native-print-agent"
      ? "apps/backoffice-web/src/components/printing/windows-native-print-agent.tsx"
      : "apps/backoffice-web/src/lib/printing/" + name + ".ts";
    const source = readFileSync(join(root, path), "utf8")
      .replace(/from "(@\/lib\/printing\/|\.\/)([^"]+)"/g, 'from "./$2.ts"')
      .replace('from "react"', 'from "./test-react.mjs"');
    writeFileSync(join(scratch, name + ".ts"), source);
  }
  writeFileSync(join(scratch, "test-react.mjs"), "export const useEffect=(fn)=>globalThis.__testEffect(fn);\n");
  const load = name => import(pathToFileURL(join(scratch, name + ".ts")).href);
  const { WindowsNativePrintAgent } = await load("windows-native-print-agent");
  const { hasLocalWindowsPrintBridge, hasReadyWindowsPrintBridge, hasCoreWindowsPrintAcceleration, prewarmWindowsHtmlRenderer, printWindowsReceiptHtml, openWindowsCashDrawerJob, testInstalledWindowsPrinter } = await load("windows-local-printer-test");
  const { WindowsBridgeTokenRejectedError } = await load("windows-bridge-readiness");
  const realSetTimeout=globalThis.setTimeout, realClearTimeout=globalThis.clearTimeout;
  const flush=()=>new Promise(resolve=>setImmediate(resolve));
  let cleanup, timers, calls, storage, jobs, behavior, resultEvents, seq=0, passed=0;
  const baseRuntime={bridge_health_url:'http://127.0.0.1:3210/health',bridge_token:'synthetic-token',native_bridge_available:true};
  const makeJob=(id, props={})=>({id,agent_attempt_id:'attempt-'+id,order_no:'BILL-'+id,kind:'html',html:'<html><body>synthetic QA receipt ฿1</body></html>',sale_receipt:true,...props});
  const json=(value,status=200)=>new Response(JSON.stringify(value),{status,headers:{'Content-Type':'application/json'}});
  function setup(runtime=baseRuntime, opts={}){
    timers=new Map(); calls=[]; storage=new Map(); jobs=[...(opts.jobs||[])]; behavior=opts; resultEvents=[];
    globalThis.setTimeout=(fn,ms=0,...args)=>{const id=++seq;timers.set(id,{fn:()=>fn(...args),ms});return id};
    globalThis.clearTimeout=(id)=>timers.delete(id);
    globalThis.window=new EventTarget();
    if(runtime!==null)window.CpIPOSWindowsRuntime={...runtime};
    window.location={origin:'https://test.invalid'};
    window.localStorage={getItem:k=>storage.get(k)??null,setItem:(k,v)=>storage.set(k,v)};
    window.setTimeout=globalThis.setTimeout;window.clearTimeout=globalThis.clearTimeout;
    globalThis.document=new EventTarget();document.visibilityState='visible';
    window.addEventListener('cpi-windows-print-agent-result',e=>resultEvents.push(e.detail));
    globalThis.__testEffect=(fn)=>{cleanup=fn()};
    globalThis.fetch=async (url,init={})=>{
      const u=String(url), body=init.body?JSON.parse(init.body):null;
      calls.push({url:u,body});
      if(u==='/api/pos/windows-print/agent'){
        if(body.action==='claim')return json({data:{jobs:jobs.length?[jobs.shift()]:[],...behavior.claimOptions}});
        if(body.action==='ack'){
          if(behavior.ackFailures>0){behavior.ackFailures--;throw new TypeError('Failed to fetch')}
          return json({data:{status:'printed'}});
        }
        if(body.action==='fail')return json({data:{status:'failed'}});
      }
      if(u==='/api/pos/windows-print/diagnostic')return json({ok:true});
      if(u==='http://127.0.0.1:3210/printers'&&behavior.printers==='token')return json({ok:false,error:{code:'bridge_token_required'}},401);
      if(u==='http://127.0.0.1:3210/print/prewarm')return behavior.prewarm==='token'?json({ok:false,error:{code:'bridge_token_required'}},401):json({ok:true});
      if(u==='http://127.0.0.1:3210/print'||u==='http://127.0.0.1:3210/cash-drawer/open'){
        if(behavior.spool==='token')return json({ok:false,error:{code:'bridge_token_required',message:'Missing or invalid CpIPOS bridge token.'}},401);
        if(behavior.spool==='ambiguous')throw new TypeError('Failed to fetch');
        if(behavior.spool==='busy')return json({ok:false,error:{code:'busy',message:'busy'}},503);
        if(u.endsWith('cash-drawer/open'))return json({ok:true,data:{opened:true,provider:'windows_raw_escpos_cash_drawer',printer_name:'XP-80',job_id:'drawer-spool'}});
        return json({ok:true,data:{printed:true,provider:body.html?'native_webview2_html_receipt':'native_dotnet_print_document',printer_name:'XP-80',job_id:'spool-1'}});
      }
      throw Error('unexpected request '+u);
    };
  }
  const countAction=a=>calls.filter(c=>c.body?.action===a).length;
  const physical=()=>calls.filter(c=>c.url==='http://127.0.0.1:3210/print'||c.url==='http://127.0.0.1:3210/cash-drawer/open');
  const mount=async()=>{WindowsNativePrintAgent();await flush();await flush()};
  const advance=async()=>{const item=[...timers.entries()].sort((a,b)=>a[1].ms-b[1].ms)[0];assert(item,'expected timer');timers.delete(item[0]);item[1].fn();await flush();await flush()};
  const wake=async()=>{window.dispatchEvent(new Event('cpi-windows-print-agent-wake'));await flush()};
  async function test(name,fn){
    try{await fn();passed++;console.log('PASS '+name)}catch(e){console.error('FAIL '+name+': '+e.stack);process.exitCode=1}
    finally{if(cleanup)cleanup();cleanup=undefined;globalThis.setTimeout=realSetTimeout;globalThis.clearTimeout=realClearTimeout}
  }
  await test('No runtime (web / browser) => zero claims',async()=>{setup(null);await mount();assert.equal(calls.length,0)});
  await test('Native listener failed => preserve routing, zero claims and no direct spool or drawer or test',async()=>{
    setup({...baseRuntime,native_bridge_available:false});
    assert.equal(hasLocalWindowsPrintBridge(),true);assert.equal(hasReadyWindowsPrintBridge(),false);
    await mount();
    await assert.rejects(printWindowsReceiptHtml('<html>QA</html>'),/ยังไม่พร้อม/);
    await assert.rejects(openWindowsCashDrawerJob({kickPin:0,pulseOnMs:100,pulseOffMs:100}),/ยังไม่พร้อม/);
    await assert.rejects(testInstalledWindowsPrinter('XP-80'),/ยังไม่พร้อม/);assert.equal(calls.length,0)
  });
  await test('Wrong endpoint, blank token => no lease',async()=>{
    setup({...baseRuntime,bridge_health_url:'https://wrong.invalid/health'});await mount();assert.equal(calls.length,0);
    setup({...baseRuntime,bridge_token:' '});await mount();assert.equal(calls.length,0)
  });
  for(const [name,job,legacy] of [
   ['Representative STARTER worker receipt fixture',makeJob('a'),true],
   ['Representative GROWTH worker receipt fixture',makeJob('b'),false],
   ['Representative BUSINESS worker receipt fixture',makeJob('c'),false],
   ['Representative RW worker receipt fixture',makeJob('d',{rw_fast_document:true}),false],
   ['Representative Optical native-text worker fixture',makeJob('e',{render_mode:'native_text',text:'QA optical',sale_receipt:false}),false],
   ['Representative Recycling worker receipt fixture',makeJob('f',{sale_receipt:false}),false],
   ['Kitchen/report document (generic HTML)',makeJob('g',{sale_receipt:false}),false],
   ['Manual historical reprint',makeJob('h',{reprint:true}),false],
   ['Drawer kick command',makeJob('i',{kind:'cash_drawer',drawer:{kickPin:0,pulseOnMs:100,pulseOffMs:100},sale_receipt:false}),false]
  ]){
    await test(name+' => single mocked spool submission, matched ACK',async()=>{
      const runtime={...baseRuntime};if(legacy)delete runtime.native_bridge_available;
      setup(runtime,{jobs:[job]});await mount();
      assert.equal(countAction('claim'),1);assert.equal(physical().length,1);assert.equal(countAction('ack'),1);assert.equal(countAction('fail'),0);
      const ack=calls.find(c=>c.body?.action==='ack').body;assert.equal(ack.job_id,job.id);assert.equal(ack.agent_attempt_id,job.agent_attempt_id);
      assert.equal(timers.size,1)
    })
  }
  await test('Exact token rejection => one attempt, failure, no subsequent lease after wake',async()=>{
   setup(baseRuntime,{jobs:[makeJob('tok'),makeJob('next')],spool:'token'});await mount();
   assert.equal(countAction('claim'),1);assert.equal(countAction('fail'),1);assert.equal(physical().length,1);assert.equal(countAction('ack'),0);assert.equal(timers.size,0);
   await wake();assert.equal(countAction('claim'),1);assert.equal(timers.size,0);
   assert.equal(calls.find(c=>c.body?.action==='fail').body.error_code,'windows_spool_failed_or_unknown')
  });
  await test('Exact drawer token rejection => no further lease',async()=>{
   setup(baseRuntime,{jobs:[makeJob('drawtok',{kind:'cash_drawer',drawer:{kickPin:0,pulseOnMs:100,pulseOffMs:100}}),makeJob('next')],spool:'token'});
   await mount();await wake();assert.equal(countAction('claim'),1);assert.equal(countAction('fail'),1);assert.equal(physical().length,1);assert.equal(timers.size,0)
  });
  for(const kind of ['ambiguous','busy']){
   await test(kind+' spool outcome => original job in ledger, later claim cannot spool it again',async()=>{
    const job=makeJob('bad-'+kind);setup(baseRuntime,{jobs:[job,job],spool:kind});await mount();
    assert.equal(physical().length,1);assert.equal(countAction('fail'),1);await advance();
    assert.equal(physical().length,1);assert.equal(countAction('fail'),2);
    assert.equal(calls.filter(c=>c.body?.action==='fail')[1].body.error_code,'windows_duplicate_prevented')
   })
  }
  await test('ACK response lost => exact ACK retries once; mocked spool submission remains one',async()=>{
   setup(baseRuntime,{jobs:[makeJob('ack')],ackFailures:1});await mount();
   assert.equal(physical().length,1);assert.equal(countAction('ack'),1);await advance();
   assert.equal(physical().length,1);assert.equal(countAction('ack'),2);assert.equal(countAction('fail'),0);
   const a=calls.filter(c=>c.body?.action==='ack');assert.deepEqual(a[0].body,a[1].body)
  });
  await test('Native readiness goes false between polls => next lease prevented',async()=>{
   setup(baseRuntime,{jobs:[makeJob('ok'),makeJob('next')]});await mount();
   window.CpIPOSWindowsRuntime.native_bridge_available=false;await advance();
   assert.equal(countAction('claim'),1);assert.equal(physical().length,1)
  });
  await test('Exact token rejected with Core warm enrollment => no claims, but stale acceleration flag must be off',async()=>{
   setup(baseRuntime,{jobs:[makeJob('warm')],spool:'token',claimOptions:{prewarm_fast_html:true,core_warm_renderer:true,fast_wake:true}});await mount();
   assert.equal(countAction('claim'),1);assert.equal(timers.size,0);
   assert.equal(hasCoreWindowsPrintAcceleration(),false,'core acceleration was still enabled after auth rejection')
  });
  await test('Rejected runtime cannot claim again after React remount; a fresh runtime can claim',async()=>{
   setup(baseRuntime,{jobs:[makeJob('once'),makeJob('after')],spool:'token'});await mount();
   const old=window.CpIPOSWindowsRuntime;
   assert.equal(hasReadyWindowsPrintBridge(),false);cleanup();cleanup=undefined;await mount();
   assert.equal(countAction('claim'),1);assert.equal(physical().length,1);
   await assert.rejects(printWindowsReceiptHtml('<html>QA retry</html>'),WindowsBridgeTokenRejectedError);
   await assert.rejects(openWindowsCashDrawerJob({kickPin:0,pulseOnMs:100,pulseOffMs:100}),WindowsBridgeTokenRejectedError);
   assert.equal(physical().length,1);
   window.CpIPOSWindowsRuntime={...old,bridge_token:'new-synthetic'};
   behavior.spool='ok';
   assert.equal(hasReadyWindowsPrintBridge(),true);await mount();
   assert.equal(countAction('claim'),2);assert.equal(physical().length,2);assert.equal(countAction('ack'),1)
  });
  await test('Manual direct token rejection also blocks future agent leases',async()=>{
   setup(baseRuntime,{jobs:[makeJob('never')],spool:'token'});
   await assert.rejects(printWindowsReceiptHtml('<html>QA direct</html>'),WindowsBridgeTokenRejectedError);
   assert.equal(hasReadyWindowsPrintBridge(),false);await mount();
   assert.equal(countAction('claim'),0);assert.equal(physical().length,1);
   await assert.rejects(testInstalledWindowsPrinter('XP-80'),WindowsBridgeTokenRejectedError);
   assert.equal(physical().length,1)
  });
  await test('Failed to fetch is not misclassified as explicit token rejection',async()=>{
   setup(baseRuntime,{spool:'ambiguous'});
   await assert.rejects(printWindowsReceiptHtml('<html>QA network</html>'),TypeError);
   assert.equal(hasReadyWindowsPrintBridge(),true)
  });
  await test('Read-only printer list authentication rejection blocks any print-test',async()=>{
   setup(baseRuntime,{printers:'token'});
   await assert.rejects(testInstalledWindowsPrinter('XP-80'),WindowsBridgeTokenRejectedError);
   assert.equal(hasReadyWindowsPrintBridge(),false);
   assert.deepEqual(calls.map(x=>x.url),['http://127.0.0.1:3210/printers']);
   await mount();assert.equal(countAction('claim'),0)
  });
  await test('Non-printing warmup exact token rejection blocks later leases',async()=>{
   setup(baseRuntime,{prewarm:'token'});
   await prewarmWindowsHtmlRenderer();
   assert.equal(hasReadyWindowsPrintBridge(),false);
   assert.equal(physical().length,0);
   await mount();assert.equal(countAction('claim'),0)
  });
  console.log('SUMMARY '+passed+' passed; '+(process.exitCode?'one or more failed':'all passed'));
} finally {
  rmSync(scratch, { recursive: true, force: true });
}
