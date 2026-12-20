import test from "node:test";
import assert from "node:assert/strict";
import {readFileSync} from "node:fs";
import {POS118_DIRECT_SCOPE,isPos118DirectScope,isPos118FoodPrintRoute,foodJobCanBeReported} from "../../apps/backoffice-web/src/lib/pos118/direct-food-scope.ts";
import {matchesPos118SavedFinancials} from "../../apps/backoffice-web/src/lib/pos118/food-financial-match.ts";
const route={source:"assignment",printerDeviceId:"b9833c1f-9c4d-4563-9f55-bd8122e4831a",runtimeDeviceCode:"POS-118",copies:1,printer:{id:"02ee72c8-083f-4c6c-a101-2acddd6b5a5a",tenant_id:POS118_DIRECT_SCOPE.tenant_id,branch_id:POS118_DIRECT_SCOPE.branch_id,printer_role:"receipt",enabled:true,connection_type:"BLUETOOTH_BRIDGE",paper_width_mm:80,metadata:{bluetooth_address:"AB:0A:01:6C:49:AE",transport_mode:"bluetooth",qa_only:true,qa55_live_receipt_enabled:true,qa56_food_order_enabled:true,qa55_raster_mode:"group192-5ms-qa55",auto_cut:true,agent_device_code:"POS-118",print_mode:"agent"}}};
test("POS-118 allows only exact tenant, branch, device code and device ID",()=>{
 assert.equal(isPos118DirectScope(POS118_DIRECT_SCOPE),true);
 for(const field of Object.keys(POS118_DIRECT_SCOPE)) assert.equal(isPos118DirectScope({...POS118_DIRECT_SCOPE,[field]:"other"}),false,field);
});
test("direct order slip allows only qualified receipt assignment",()=>{
 assert.equal(isPos118FoodPrintRoute(route),true);
 for(const [key,value] of [["source","legacy"],["runtimeDeviceCode","POS-119"],["copies",2],["printerDeviceId","other"]])
  assert.equal(isPos118FoodPrintRoute({...route,[key]:value}),false,key);
 for(const [key,value] of [["id","other"],["tenant_id","other"],["branch_id","other"],["printer_role","kitchen"],["enabled",false],["connection_type","USB"],["paper_width_mm",58]])
  assert.equal(isPos118FoodPrintRoute({...route,printer:{...route.printer,[key]:value}}),false,key);
 for(const [key,value] of [["bluetooth_address","AB:0A:8B:7E:2E:6D"],["bluetooth_mac","AB:0A:8B:7E:2E:6D"],["qa56_food_order_enabled",false],["qa55_live_receipt_enabled",false],["qa_only",false],["auto_cut",false],["agent_device_code","other"],["qa55_raster_mode","other"],["print_mode","server"],["server_direct_print",true],["process_on_server",true],["transport_mode","usb"]])
  assert.equal(isPos118FoodPrintRoute({...route,printer:{...route.printer,metadata:{...route.printer.metadata,[key]:value}}}),false,key);
});
test("ambiguous or failed prior job not reported as newly queued",()=>{
 for(const status of ["pending","printing","printed"])assert.equal(foodJobCanBeReported(status),true);
 for(const status of ["retrying","failed","cancelled","unknown",""])assert.equal(foodJobCanBeReported(status),false);
});
test("independent policy source and database gate are not coupled to printer assignment",()=>{
 const policy=readFileSync("apps/backoffice-web/src/lib/pos118/direct-food-policy.ts","utf8");
 const sql=readFileSync("docs/ops/pos118-custom-food-schema-review.sql","utf8");
 assert.match(policy,/pos118_custom_food_policy/);
 assert.doesNotMatch(policy,/printer_profiles|resolvePrinterRoutes/);
 assert.match(sql,/FROM public.pos118_custom_food_policy p/);
 assert.match(sql,/s.device_code='POS-118'/);
 assert.match(sql,/NOT EXISTS \(SELECT 1 FROM public.kitchen_tickets/);
 assert.doesNotMatch(sql,/insert into public.pos118_custom_food_policy/i);
});

test("receipt history cannot retry POS118 food-order spool as a paid receipt",()=>{
 const service=readFileSync("apps/backoffice-web/src/lib/printing/print-service.ts","utf8");
 const reprint=service.slice(service.indexOf("export async function reprintOrderReceipt"),service.indexOf("export async function enqueuePrintJobsForOrderSnapshot"));
 assert.match(reprint,/pos118Branch/);
 assert.match(reprint,/paid\.data\.status!=="completed"/);
 assert.match(reprint,/metadata->>request_source\.is\.null,metadata->>request_source\.neq\.pos_food_order_confirm/);
 assert.match(reprint,/failed\.metadata\?\.request_source==="pos_food_order_confirm"/);
 const pos=readFileSync("apps/backoffice-web/src/app/api/pos/receipts/[orderId]/reprint/route.ts","utf8");
 assert.match(pos,/paid\.data\.status!=="completed"/);
});

test("manager-controlled prices use a distinct restricted table, not legacy browser-writable ingredients",()=>{
 const sql=readFileSync("docs/ops/pos118-custom-food-schema-review.sql","utf8");
 assert.match(sql,/create table public\.pos118_custom_ingredient_prices/);
 assert.match(sql,/alter table public\.pos118_custom_ingredient_prices enable row level security/);
 assert.match(sql,/revoke all on public\.pos118_custom_ingredient_prices from public, anon, authenticated, service_role/);
 assert.match(sql,/grant select,insert,update on public\.pos118_custom_ingredient_prices to service_role/);
 assert.match(sql,/POS118_INGREDIENT_SCOPE_INVALID/);
 assert.doesNotMatch(sql,/alter table public\.ingredients add column/);
 const api=readFileSync("apps/backoffice-web/src/app/api/pos/pos118-ingredient-prices/route.ts","utf8");
 assert.match(api,/\["owner","manager"\]\.includes\(scope\.session\.role\)/);
 assert.match(api,/from\("pos118_custom_ingredient_prices"\)\.upsert/);
 assert.match(api,/if\(ingredient.error\|\|!ingredient.data\)/);
});


test("direct food queue permits the first claim only, no automatic replay",()=>{
 const service=readFileSync("apps/backoffice-web/src/lib/pos118/direct-food-print.ts","utf8");
 assert.match(service,/maxRetryCount:1,/);
 assert.doesNotMatch(service,/maxRetryCount:0,/);
 assert.match(service,/idempotencyKey:`food:/);
});
test("food confirm has bounded request including body and does not auto retry, with lock cleanup",()=>{
 const ui=readFileSync("apps/backoffice-web/src/components/pos/pos-sales-module.tsx","utf8");
 const action=ui.slice(ui.indexOf("async function confirmPos118FoodOrder("),ui.indexOf("function renderCartContent()"));
 assert.match(action,/fetchJsonWithTimeout[\s\S]*?\/api\/pos\/pos118-food-confirm[\s\S]*?15000,0/);
 assert.doesNotMatch(action,/await fetch\("\/api\/pos\/pos118-food-confirm"/);
 assert.match(action,/finally\s*\{\s*pos118FoodConfirmLockRef\.current=false;\s*checkoutRequestLockRef\.current=false;\s*setSubmitting\(false\)/);
});

test("order proof requires server-authorized session and prevents legacy fallback",()=>{
 const sql=readFileSync("docs/ops/pos118-custom-food-schema-review.sql","utf8");
 const sales=readFileSync("apps/backoffice-web/src/app/api/pos/sales/route.ts","utf8");
 const service=readFileSync("apps/backoffice-web/src/lib/services/pos-sales-service.ts","utf8");
 const print=readFileSync("apps/backoffice-web/src/lib/pos118/direct-food-print.ts","utf8");
 assert.match(sql,/revoke all on app\.pos118_food_tx_context from public,anon,authenticated,service_role/);
 assert.match(sql,/grant execute on function public\.create_pos118_food_order_tx\(uuid,jsonb\) to service_role/);
 assert.match(sql,/ps\.device_id='03af6b52-18e3-4a55-a480-8d10ba51d354'::uuid/);
 assert.match(sql,/ps\.status='active' and ps\.expires_at>now\(\)/);
 assert.match(sql,/FROM public\.pos118_food_order_origin x WHERE x\.order_id=v_order\.id/);
 assert.match(sql,/join public\.pos118_food_order_origin x on x\.order_id=o\.id/);
 assert.match(sales,/pos118SessionId: pos118CustomPricingEnabled \? scope\.session\.id/);
 assert.match(service,/baseInvoker<T>\("create_pos118_food_order_tx"/);
 assert.match(service,/if \(args\.pos118SessionId\) return \{ok:false as const,\.\.\.parsed\}/);
 assert.match(print,/order\.shift_id!==args\.session\.shift_id/);
 assert.match(print,/from\("pos118_food_order_origin"\)/);
});

test("committed pilot food orders use scoped atomic edit for both modes",()=>{
 const sql=readFileSync("docs/ops/pos118-custom-food-schema-review.sql","utf8");
 const route=readFileSync("apps/backoffice-web/src/app/api/pos/sales/route.ts","utf8");
 assert.match(sql,/create function public\.replace_pos118_food_order_tx/);
 assert.match(sql,/grant execute on function public\.replace_pos118_food_order_tx\(uuid,jsonb\) to service_role/);
 assert.match(sql,/app\.current_order_ingredient_requirements\(s\.tenant_id,s\.branch_id,oid,kind::public\.order_type\)/);
 assert.match(sql,/POS118_TOTAL_MISMATCH/);
 assert.match(sql,/POS118_STOCK_UNAVAILABLE/);
 assert.match(route,/supabase\.rpc\("replace_pos118_food_order_tx"/);
 assert.match(route,/!pos118CustomPricingEnabled && normalizedBody\.native_mobile/);
});

test("food draft request is retired only after an acknowledged bill and persists through uncertain retries",()=>{
 const ui=readFileSync("apps/backoffice-web/src/components/pos/pos-sales-module.tsx","utf8");
 const action=ui.slice(ui.indexOf("async function confirmPos118FoodOrder("),ui.indexOf("function renderCartContent()"));
 assert.match(action,/if\(!pending\)\{[\s\S]*?idempotencyKey:newIdempotencyKey\(\)/);
 assert.match(action,/retainPos118FoodSave\(pending\);[\s\S]*?submitOrder\(pending.payload/);
 assert.match(action,/setActiveOrder\(saved\);[\s\S]*?localStorage.setItem\(ACTIVE_ORDER_KEY,JSON.stringify\(saved\)\);[\s\S]*?retirePos118FoodSave\(pending.payload.idempotencyKey\);/);
 assert.match(action,/if\(newlyRetained && !acknowledged && pending && preTransactionRejection\)/);
 const checkout=ui.slice(ui.indexOf("async function handleCheckout()"),ui.indexOf("async function retryPendingSubmit()"));
 assert.match(checkout,/readPos118FoodSave\(\)[\s\S]*?await confirmPos118FoodOrder\(false\);\s*return;/);
 assert.match(ui,/localStorage.setItem\(pos118FoodSaveStorageKey,JSON.stringify\(value\)\)/);
 assert.match(ui,/function clearCart\(\)\s*\{\s*if \(pos118FoodConfirmLockRef.current \|\| rejectPos118PendingEdit\(\)\) return/);
});

test("committed food request is recovered before repricing; alternate legacy clear is guarded transactionally",()=>{
 const sales=readFileSync("apps/backoffice-web/src/app/api/pos/sales/route.ts","utf8");
 const lookup=sales.indexOf('const requestId=req.headers.get("x-idempotency-key")');
 const pricing=sales.indexOf("const pricing = await resolveOrderPricing",lookup);
 assert.ok(lookup>0 && pricing>lookup);
 const block=sales.slice(lookup,pricing);
 assert.match(block,/eq\("request_id",requestId\)/);
 assert.match(block,/origin.data.device_id!==scope.session.device_id/);
 assert.match(block,/order.created_by!==scope.session.user_id/);
 assert.match(block,/duplicate_request:true/);
 const sql=readFileSync("docs/ops/pos118-custom-food-schema-review.sql","utf8");
 assert.match(sql,/POS118_DINE_REPLACE_FUNCTION_DRIFT/);
 assert.match(sql,/POS118_REQUIRES_SCOPED_REPLACEMENT/);
 const clear=readFileSync("apps/backoffice-web/src/app/api/pos/sales/clear-dine-in/route.ts","utf8");
 assert.match(clear,/POS118_REQUIRES_SCOPED_REPLACEMENT.*status: 409/);
});

test("scoped new order commits financial snapshot and dine-in attachment with stock; duplicate cannot rewrite",()=>{
 const sql=readFileSync("docs/ops/pos118-custom-food-schema-review.sql","utf8");
 const create=sql.slice(sql.indexOf("create function public.create_pos118_food_order_tx"),sql.indexOf("create function public.replace_pos118_food_order_tx"));
 assert.match(create,/if not r.duplicate_request then[\s\S]*?tax_total=v_tax,grand_total=v_total,total_amount=v_total/);
 assert.match(create,/update public.table_bill_sessions bs set status='ordering',order_id=r.order_id/);
 assert.match(create,/POS118_FINANCIAL_SNAPSHOT_REQUIRED/);
 const service=readFileSync("apps/backoffice-web/src/lib/services/pos-sales-service.ts","utf8");
 assert.match(service,/p_financial_snapshot:\{/);
 assert.match(service,/!args.requireAtomicOrder && !args.pos118SessionId/);
 assert.match(service,/!args.pos118SessionId && input.order_type === "dine_in"/);
 assert.match(service,/metadata.pos118_financial_snapshot_v1!==true/);
});

test("legacy create replays cannot adopt POS118 origin or overwrite committed financial snapshot",()=>{
 const service=readFileSync("apps/backoffice-web/src/lib/services/pos-sales-service.ts","utf8");
 const helper=service.slice(service.indexOf("async function rejectLegacyPos118OrderReplay"),service.indexOf("function firstRow"));
 assert.match(helper,/auth.tenantId!==POS118_DIRECT_SCOPE.tenant_id/);
 assert.match(helper,/from\("pos118_food_order_origin"\).select\("order_id"\)/);
 assert.match(helper,/pos118_request_origin_conflict/);
 assert.match(service,/if \(existingOrder\) \{\s*const originConflict=await rejectLegacyPos118OrderReplay\(auth,existingOrder.id\);\s*if\(originConflict\)return originConflict;/);
 const canonical=service.slice(service.indexOf("export async function executeCreatePosOrderTransaction"));
 assert.match(canonical,/if\(!args.pos118SessionId && row.duplicate_request\)\{\s*const originConflict=await rejectLegacyPos118OrderReplay\(auth,row.order_id\);\s*if\(originConflict\)return originConflict;[\s\S]*?snapshotSyncError/);
});

test("compact legacy order route rejects POS118 immutable origin before downstream writes",()=>{
 const create=readFileSync("apps/backoffice-web/src/app/api/pos/orders/route.ts","utf8");
 const post=create.slice(create.indexOf("export async function POST"));
 assert.match(post,/supabase\.rpc\("create_pos_order_tx"[\s\S]*?const orderId = String\(createdRow\?\.order_id[\s\S]*?const originConflict = await rejectLegacyPos118OrderReplay\(\{\s*tenantId: scope\.session\.tenant_id, branchId: scope\.session\.branch_id\s*\}, orderId\);\s*if \(originConflict\) return fail\(originConflict\.code, originConflict\.message, originConflict\.status\);[\s\S]*?\.from\("orders"\)\s*\.update\(/);
});

test("POS118 unchanged items do not skip discount, tax or member changes before food confirm or payment",()=>{
 const saved={total_amount:100,tax_total:0,member_code:null};
 const expected={total:100,tax:0,memberCode:null};
 assert.equal(matchesPos118SavedFinancials(saved,expected),true);
 assert.equal(matchesPos118SavedFinancials(saved,{...expected,total:90}),false);
 assert.equal(matchesPos118SavedFinancials({...saved,total_amount:90},{...expected,total:100}),false);
 assert.equal(matchesPos118SavedFinancials(saved,{...expected,tax:7}),false);
 assert.equal(matchesPos118SavedFinancials(saved,{...expected,memberCode:"new-member"}),false);
 assert.equal(matchesPos118SavedFinancials({...saved,tax_total:null},expected),false);
 assert.equal(matchesPos118SavedFinancials(null,expected),false);
 const ui=readFileSync("apps/backoffice-web/src/components/pos/pos-sales-module.tsx","utf8");
 const checkout=ui.slice(ui.indexOf("async function handleCheckout()"),ui.indexOf("async function retryPendingSubmit()"));
 assert.match(checkout,/const pos118FinancialsMatch = !pos118DirectFoodEnabled \|\| matchesPos118SavedFinancials\(currentQueuedOrder/);
 assert.match(checkout,/shouldSkipDineInSubmit\(\{[\s\S]*?\}\) && pos118FinancialsMatch;/);
 assert.match(checkout,/canSkipPos118TakeawaySubmit=[\s\S]*?pos118FinancialsMatch;/);
 const confirm=ui.slice(ui.indexOf("async function confirmPos118FoodOrder("),ui.indexOf("function renderCartContent()"));
 assert.match(confirm,/lastCommittedCartSignature!==signature \|\| !matchesPos118SavedFinancials\(saved,[\s\S]*?total: taxBreakdown.grand_total/);
});

test("POS118 authenticated recovery of a closed bill clears its durable intent before any print or new sale",()=>{
 const ui=readFileSync("apps/backoffice-web/src/components/pos/pos-sales-module.tsx","utf8");
 const confirm=ui.slice(ui.indexOf("async function confirmPos118FoodOrder("),ui.indexOf("function renderCartContent()"));
 const identity=confirm.indexOf("if(!recovered?.id ||");
 const terminal=confirm.indexOf('if(["cancelled","completed","paid"].includes(recovered.status))');
 const queued=confirm.indexOf('if(recovered.status!=="queued")');
 assert.ok(identity>=0 && terminal>identity && queued>terminal);
 const terminalBlock=confirm.slice(terminal,queued);
 assert.match(terminalBlock,/clearClosedBillUiState\([\s\S]*?localStorage\.removeItem\(ACTIVE_ORDER_KEY\);\s*retirePos118FoodSave\(pending.payload.idempotencyKey\);[\s\S]*?return;/);
 assert.doesNotMatch(terminalBlock,/submitOrder\(|fetchJsonWithTimeout\(|wakeNativePrintAgent\(/);
});
