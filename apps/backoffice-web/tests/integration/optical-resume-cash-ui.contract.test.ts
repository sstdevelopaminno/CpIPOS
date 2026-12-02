import {readFileSync} from "node:fs";
import {describe,expect,it} from "vitest";
const source=(p:string)=>readFileSync(new URL("../../src/"+p,import.meta.url),"utf8");
describe("Optical cash recovery form release boundary",()=>{
 it("requires both server-side rollout flags and current verified eligible bill",()=>{
  const route=source("app/api/pos/optical/pending-recovery/route.ts");
  expect(route).toContain('process.env.OPTICAL_RESUME_CASH_V1_ENABLED==="true"');
  expect(route).toContain('process.env.OPTICAL_RESUME_CASH_UI_V1_ENABLED==="true"');
  expect(route).toContain('resume_cash_enabled:resumeCashEnabled');
  const ui=source("components/pos-preview/pos-optical-pending-recovery.tsx");
  for(const s of ['data.resume_cash_enabled===true','!data.overdue','row.status==="queued"','row.currency_code==="LAK"','!row.has_payment_records','Number(row.paid_total)===0'])expect(ui).toContain(s);
 });
 it("persists an exact attempt before explicit POST, never automatically collects again",()=>{
  const s=source("components/pos-preview/pos-optical-resume-cash-form.tsx");
  expect(s.indexOf('sessionStorage.setItem(storageKey,JSON.stringify(current))')).toBeLessThan(s.indexOf('await fetch('));
  for(const x of ['inFlight.current||!ready||blocked||!confirmed||!valid','current.cash!==entered||current.due!==due','"x-idempotency-key":current.key','expected_due:current.due','confirm_cash_received:true','Do not collect more cash','onClick={()=>void submit()}'])expect(s).toContain(x);
  expect(s).not.toContain('sessionStorage.removeItem');
 });
});
