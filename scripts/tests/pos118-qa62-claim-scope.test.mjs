import test from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { POS118_QA62_AGENT, POS118_QA62_PRINTER_ID, isPos118Qa62ClaimAgent, isPos118Qa62ClaimPrinter } from "../../apps/backoffice-web/src/lib/printing/pos118-qa62-claim-scope.ts";
const read = path => readFileSync(new URL("../../" + path, import.meta.url), "utf8");
test("only the exact authenticated Android agent may use the isolated claim", () => {
  const agent = { ...POS118_QA62_AGENT, metadata: {runtime: "android_native_print_agent"} };
  assert.equal(isPos118Qa62ClaimAgent(agent), true);
  for (const field of ["id", "tenant_id", "branch_id", "device_code"]) {
    assert.equal(isPos118Qa62ClaimAgent({ ...agent, [field]: "other" }), false);
  }
  assert.equal(isPos118Qa62ClaimAgent({ ...agent, metadata: { runtime: "windows_native" } }), false);
  assert.equal(isPos118Qa62ClaimAgent({ ...agent, metadata: null }), false);
});
test("unassigned, alternate and conflicting device profiles cannot enter QA62 lease", () => {
  const printer = {id: POS118_QA62_PRINTER_ID, enabled: true, connection_type: "BLUETOOTH_BRIDGE", paper_width_mm:80,
    metadata: {transport_mode:"bluetooth", bluetooth_address:"AB:0A:8B:7E:2E:6D"}};
  assert.equal(isPos118Qa62ClaimPrinter(printer), true);
  for (const patch of [{id:"foreign"}, {enabled:false}, {paper_width_mm:58}, {connection_type:"NETWORK_ESC_POS"}]) {
    assert.equal(isPos118Qa62ClaimPrinter({...printer,...patch}),false);
  }
  for (const patch of [{bluetooth_address:"AB:0A:8B:7E:49:AE"},{bluetooth_mac:"AB:0A:8B:7E:49:AE"},{bluetooth_mac:123},{transport_mode:"lan"},{qa_only:true}]) {
    assert.equal(isPos118Qa62ClaimPrinter({...printer,metadata:{...printer.metadata,...patch}}),false);
  }
});
test("scope is filtered and guarded before the lease RPC; ordinary agents keep ordinary path", () => {
  const src = read("apps/backoffice-web/src/lib/printing/print-agent-claim-stabilized.ts");
  const authorization = src.indexOf("if (scopedQa62 && !isPos118Qa62ClaimAgent(agent)) return [];");
  const exactQuery = src.indexOf('profileQuery.eq("id", POS118_QA62_PRINTER_ID)');
  const prelease = src.indexOf("if (scopedQa62 && (printerIds.length !== 1 || printerIds[0] !== POS118_QA62_PRINTER_ID)) return [];");
  const rpc = src.indexOf('.rpc("claim_print_jobs_v2"');
  assert.ok(authorization > 0 && exactQuery > authorization && prelease > exactQuery && rpc > prelease);
  assert.match(src,/if \(!scopedQa62 && cached/);
  assert.match(src,/if \(!scopedQa62\) printerIdCache.set/);
  assert.match(src,/p_limit: scopedQa62 \? 1 : claimLimit/);
  assert.match(src,/p_printer_ids: printerIds/);
  const main = read("apps/backoffice-web/src/app/api/print-agent/v1/jobs/claim/route.ts");
  assert.match(main,/new URL\(req.url\).pathname === POS118_QA62_CLAIM_PATH/);
  assert.match(main,/if \(scopedQa62 && !isPos118Qa62ClaimAgent\(agent\)\)/);
  assert.match(main,/scope: POS118_QA62_CLAIM_SCOPE/);
  assert.match(main,/claim_scope: POS118_QA62_CLAIM_SCOPE/);
  const dedicated = read("apps/backoffice-web/src/app/api/print-agent/v1/jobs/claim-pos118-qa62/route.ts");
  assert.match(dedicated,/if \(new URL\(req.url\).pathname !== POS118_QA62_CLAIM_PATH\)/);
  assert.match(dedicated,/return claim\(req\)/);
});
