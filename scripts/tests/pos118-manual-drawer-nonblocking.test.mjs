import test from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { stripTypeScriptTypes } from "node:module";
import { runInNewContext } from "node:vm";

const source = readFileSync(new URL("../../apps/backoffice-web/src/components/pos/pos-sales-module.tsx", import.meta.url), "utf8");
const openStart = source.indexOf("  async function openCashDrawerManually()");
const observerStart = source.indexOf("  // Observe only the command returned by this manual POST.", openStart);
const observerEnd = source.indexOf("  useEffect(() => {\n    if (!isHydrated", observerStart);
assert.ok(openStart >= 0 && observerStart > openStart && observerEnd > observerStart);
const handler = stripTypeScriptTypes(source.slice(openStart, observerStart), { mode: "strip" });
const observer = stripTypeScriptTypes(source.slice(observerStart, observerEnd), { mode: "strip" });

function harness() {
  let now = 10000, sequence = 0, posts = 0, wakes = 0, reads = 0, cleanup;
  const timers = new Map();
  const statuses = [];
  const eventId = "11111111-1111-1111-1111-111111111111";
  const c = {
    pos118CheckoutPrintEnabled: true, cashDrawerOpening: false, cashDrawerCoolingDown: false,
    cashDrawerReady: true, drawerIllustrationEnabled: true, suphalakDrawerVisualEnabled: false,
    cashDrawerAttemptRef: { current: 0 }, pos118DrawerCommandRef: { current: null },
    cashDrawerModal: {open: false, status:"opening", message:""}, lang:"en",
    POS118_UUID: /^[0-9a-f-]{36}$/, Date: { now: () => now },
    AbortController, URLSearchParams, Error,
    text: { cashDrawerReasonDefault:"manual", openingCashDrawer:"opening", cashDrawerOpenFailed:"failed" },
    localSaleLabel: (_, en) => en, pushSubmitMessage() {},
    setCashDrawerOpening(value) { c.cashDrawerOpening = value; },
    setCashDrawerCoolingDown(value) { c.cashDrawerCoolingDown = value; },
    setCashDrawerModal(value) { c.cashDrawerModal = typeof value === "function" ? value(c.cashDrawerModal) : value; },
    async fetchJsonWithTimeout(url, options) {
      assert.equal(url, "/api/pos/cash-drawer/open"); assert.equal(options.method,"POST"); posts++;
      return {response:{ok:true},body:{data:{command_queued:true,event_id:eventId}}};
    },
    async fetch(url, options) {
      assert.equal(options.method, undefined); assert.equal(options.credentials,"include");
      assert.ok(url.includes("document=drawer") && url.includes(eventId)); reads++;
      const status = statuses.shift() ?? "pending";
      if (status === "network_error") throw new Error("offline");
      if (status === "denied") return {status:403,ok:false};
      return {status:200,ok:true,json:async()=>({data:{status}})};
    },
    wakeNativePrintAgent() { wakes++; },
    window: {
      setTimeout(fn, ms) { const id = ++sequence; timers.set(id,{fn,ms}); return id; },
      clearTimeout(id) { timers.delete(id); }
    },
    useEffect(fn) { cleanup = fn(); }
  };
  const open = runInNewContext(handler + "\nopenCashDrawerManually", c);
  const observe = () => runInNewContext(observer, c);
  const flush = async () => { for(let i=0;i<5;i++) await Promise.resolve(); };
  const nextPoll = async (advance=850) => {
    now += advance;
    const found = [...timers].find(([,t])=>t.ms<=850);
    assert.ok(found,"bounded next poll");
    timers.delete(found[0]); await found[1].fn(); await flush();
  };
  return { c, open, observe, statuses, flush, nextPoll, stop:()=>cleanup?.(),
    counts:()=>({posts,wakes,reads}), clock:()=>now };
}

test("scoped drawer command does not block other cashier controls and has no automatic retry button", () => {
  const ui = source.slice(source.indexOf("{cashDrawerModal.open && pos118CheckoutPrintEnabled ? ("),source.indexOf(") : cashDrawerModal.open ? (",source.indexOf("{cashDrawerModal.open && pos118CheckoutPrintEnabled ? (")));
  assert.match(ui,/role="status"/); assert.match(ui,/pointer-events-none/);
  assert.doesNotMatch(ui,/aria-modal|payment-modal-backdrop|openCashDrawerManually/);
  assert.match(source,/openCashDrawerDisabled=\{isBusy \|\| cashDrawerCoolingDown \|\| \(pos118CheckoutPrintEnabled && cashDrawerModal.command === "queued"\)\}/);
});

test("rapid clicks and subsequent clicks during pending command cannot POST twice; scoped pending wakes are limited", async () => {
  const h=harness();
  await Promise.all([h.open(),h.open()]);
  assert.deepEqual(h.counts(),{posts:1,wakes:1,reads:0});
  h.c.cashDrawerCoolingDown=false;
  await h.open();
  assert.equal(h.counts().posts,1);
  h.observe(); await h.flush();
  for(let i=0;i<7;i++) await h.nextPoll(2500);
  assert.equal(h.counts().wakes,5);
  assert.equal(h.counts().posts,1);
  h.statuses.push("sent"); await h.nextPoll();
  assert.equal(h.c.cashDrawerModal.command,"sent");
  assert.equal(h.c.pos118DrawerCommandRef.current,null);
  h.stop();
});

test("network failures do not wake or replay; a denied observation ends unknown", async () => {
  const h=harness();
  await h.open();
  h.statuses.push("network_error","denied");
  h.observe(); await h.flush();
  await h.nextPoll(3000);
  assert.equal(h.counts().posts,1); assert.equal(h.counts().wakes,1);
  assert.equal(h.c.cashDrawerModal.command,"unknown");
  assert.equal(h.c.pos118DrawerCommandRef.current,null);
  h.stop();
});

test("deadline persists across effect restarts and unknown is never treated as sent", async () => {
  const h=harness(); await h.open(); h.observe(); await h.flush();
  await h.nextPoll(20000); h.stop(); h.c.lang="th"; h.observe(); await h.flush();
  await h.nextPoll(4000);
  assert.equal(h.c.cashDrawerModal.command,"unknown"); assert.equal(h.counts().posts,1);
  assert.equal(h.c.pos118DrawerCommandRef.current,null); h.stop();
});
