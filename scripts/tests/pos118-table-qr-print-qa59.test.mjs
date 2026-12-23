import test from "node:test";
import assert from "node:assert/strict";
import {readFileSync} from "node:fs";
const read = path => readFileSync(new URL("../../"+path,import.meta.url),"utf8");
const route=read("apps/backoffice-web/src/app/api/pos/tables/[tableId]/print-order-qr/route.ts");
const issue=read("apps/backoffice-web/src/app/api/pos/tables/[tableId]/qr-order/route.ts");
const modal=read("apps/backoffice-web/src/components/pos/table-qr-order-modal.tsx");

test("dedicated table QR print is scoped by verified session, station, permissions, device and shift",()=>{
 assert.match(route,/!isPos118PrintScope\(session\) \|\| session.device_id !== POS118_DEVICE_ID/);
 assert.match(route,/requiredPermissions:\["sales:enter","sale:create","receipts:view"\]/);
 assert.match(route,/auth.userId !== session.user_id/);
 assert.match(route,/requirePosApiFeature\(auth,"qr_table_ordering"\)/);
 assert.match(route,/active.data\?\.status !== "active" \|\| policy.status !== "active" \|\| policy.block_sales/);
 assert.match(route,/shift.id !== session.shift_id/);
 assert.match(issue,/pos118NativeQrPrint = isPos118PrintScope\(session\) && session.device_id === POS118_DEVICE_ID && session.user_id === auth.userId/);
});
test("checks active scoped QR and table bill, builds signed canonical QR, never accepts client HTML or fake order",()=>{
 assert.match(route,/\.from\("table_qr_sessions"\)[^\n]*\.eq\("tenant_id",session.tenant_id\)[^\n]*\.eq\("branch_id",session.branch_id\)[^\n]*\.eq\("status","active"\)/);
 assert.match(route,/tableSession.data.closed_at/);
 assert.match(route,/buildTableQrToken\(qrId\)/);
 assert.match(route,/https:\/\/pos.cuttingpointinnovation.com\/table-order\//);
 assert.match(route,/QRCode.toDataURL\(url,\{errorCorrectionLevel:"M",margin:4,width:480/);
 assert.match(route,/@page\{size:80mm auto/);
 assert.doesNotMatch(route,/body\.(receipt_html|order_url|order_id|printer_id|command)/);
 assert.match(route,/orderId:null,printerRole:"receipt"/);
 assert.match(route,/document_type:"table_qr",request_source:SOURCE/);
});
test("no fallback or fan-out; exact QA59 ready agent, profile and enabled receipt assignment",()=>{
 assert.match(route,/String\(a.metadata\?\.app_version_code\)!=="59"/);
 assert.match(route,/routes.length!==1\|\|r.source!=="assignment"/);
 assert.match(route,/r.printerDeviceId!==PRINTER_DEVICE\|\|r.runtimeDeviceCode!=="POS-118"\|\|r.copies!==1/);
 assert.match(route,/r.printer.id!==PROFILE/);
 assert.match(route,/m.bluetooth_address!==MAC/);
 assert.match(route,/m.qa59_table_qr_enabled!==true/);
 assert.match(route,/metadata.assigned_agent_id \?\? metadata.assigned_agent_ids \?\? metadata.agent_id \?\? metadata.agent_ids/);
 assert.match(route,/return ids.length === 1 && ids\[0\] === PRINT_AGENT/);
 assert.match(route,/!isExclusiveQa59Agent\(m\)/);
 assert.match(route,/maxRetryCount:1/);
});
test("one deterministic QR job per session; status is read-only and no secret payload returned",()=>{
 assert.match(route,/const JOB_KEY = \(qrId: string\) => "pos118-table-qr:" \+ qrId/);
 assert.match(route,/idempotencyKey:JOB_KEY\(qrId\)/);
 const get=route.slice(route.indexOf("export async function GET"));
 assert.match(get,/\.select\("id,status,agent_error_code"\)/);
 assert.match(get,/\.eq\("idempotency_key",JOB_KEY\(qrId\)\)/);
 assert.doesNotMatch(get,/enqueuePrintJob|processPrintJob|\.update\(|\.insert\(/);
 assert.match(modal,/checking\?\{method:"GET",cache:"no-store"\}/);
 assert.match(modal,/\+\+count<8/);
 assert.match(modal,/เครื่องตอบรับงานพิมพ์แล้ว โปรดตรวจสอบกระดาษ/);
});
test("other devices preserve existing QR 58mm route",()=>{
 assert.match(modal,/if \(data.pos118_native_qr_print\) \{/);
 assert.match(modal,/"\/api\/pos\/receipts\/bluetooth"/);
 assert.match(modal,/@page\{size:58mm auto/);
 assert.match(modal,/receipt_html: html/);
 assert.match(issue,/pos118NativeQrPrint \? \{\.\.\.data,pos118_native_qr_print:true\} : data/);
});
