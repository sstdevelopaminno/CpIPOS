import {describe,it,expect} from "vitest";
import {readFileSync} from "node:fs";
import {resolve} from "node:path";
const src=readFileSync(resolve(process.cwd(),"src/components/pos-preview/pos-receipts-workspace.tsx"),"utf8");
describe("Optical receipt summary popup",()=>{
 it("opens only on explicit Optical action, never restores the old inline preference",()=>{
  expect(src).toContain("const [opticalSummaryOpen, setOpticalSummaryOpen] = useState(false)");
  expect(src).toContain("if (opticalMode) { setOpticalSummaryOpen(true); return; }");
  expect(src).not.toContain("cpipos_custom_optical_receipts_summary_visible_v1");
  expect(src).toContain("!opticalMode && summaryVisible");
  expect(src).toContain("window.localStorage.setItem(RECEIPT_SUMMARY_VISIBILITY_KEY");
 });
 it("uses the native modal top layer, Escape and close, restores focus and avoids overlapping receipt detail/PIN",()=>{
  expect(src).toContain("opticalMode && opticalSummaryOpen && !detailOpen && !reprint");
  expect(src).toContain("dialog.showModal()");
  expect(src).toContain("if (dialog.open) dialog.close()");
  expect(src).toContain("trigger?.isConnected) trigger.focus()");
  expect(src).toContain('aria-haspopup={opticalMode ? "dialog" : undefined}');
  expect(src).toContain('aria-labelledby="optical-receipt-summary-title"');
  expect(src).toContain("onCancel={(event) => { event.preventDefault(); setOpticalSummaryOpen(false); }}");
  expect(src).toContain("overflow-y-auto overscroll-contain");
 });
 it("reuses the authoritative aggregate for all currencies and hides stale amounts on loading or error",()=>{
  expect(src).toContain('["THB", "LAK", "USD", "UNKNOWN"] as const');
  expect(src).toContain("payload?.summary.receiptCount");
  expect(src).toContain("payload?.summary.completedCount");
  expect(src).toContain("payload?.summary.byCurrency?.[code]?.grossTotal");
  expect(src).toContain("payload?.summary.byCurrency?.[code]?.paidTotal");
  expect(src).toContain("payload.range.label");
  expect(src.match(/\{summaryMetrics\}/g)).toHaveLength(2);
  expect(src).toContain('loading ? <p role="status"');
  expect(src).toContain('error ? <p role="alert"');
 });
});
