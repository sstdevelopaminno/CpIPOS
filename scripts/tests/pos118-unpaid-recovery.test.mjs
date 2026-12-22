import test from "node:test";
import assert from "node:assert/strict";
import {readFileSync} from "node:fs";
import {parseRecoveryBills,parseRecoveryTerms,parseRecoveryCommand,parseRecoveryResult} from "../../apps/backoffice-web/src/lib/pos118/unpaid-recovery-contract.ts";
const a="00000000-0000-0000-0000-000000000091",b="00000000-0000-0000-0000-000000000092";
const bill={order_id:a,order_no:"SYN-01",order_type:"dine_in",total_satang:12300};
const terms={order_id:a,request_id:b,expected_total_satang:12300,reason:"session expired",no_cash_confirmed:true};
test("recovery list is bounded, exact and unique",()=>{
 assert.deepEqual(parseRecoveryBills([bill]),[bill]);
 assert.deepEqual(parseRecoveryBills([]),[]);
 for(const value of [[bill,bill],[{...bill,tenant_id:a}],[{...bill,total_satang:0}],[{...bill,order_type:"delivery"}],Array(101).fill(bill)])assert.throws(()=>parseRecoveryBills(value));
});
test("no cash confirmation and immutable reason/amount required; PIN never in terms",()=>{
 assert.deepEqual(parseRecoveryTerms(terms),terms);
 assert.deepEqual(parseRecoveryCommand({action:"list"}),{action:"list"});
 assert.deepEqual(parseRecoveryCommand({action:"cancel",...terms,manager_pin:"1234"}),{action:"cancel",...terms,manager_pin:"1234"});
 for(const value of [{...terms,no_cash_confirmed:false},{...terms,expected_total_satang:0},{...terms,reason:" "},{...terms,manager_pin:"1234"},{...terms,branch_id:a}])assert.throws(()=>parseRecoveryTerms(value));
 assert.throws(()=>parseRecoveryCommand({action:"cancel",...terms,manager_pin:"12"}));
});
test("response must match request and exact bill amount; pin failures are not a cancellation",()=>{
 const result={status:"cancelled",order_id:a,request_id:b,total_satang:12300,duplicate_request:false};
 assert.deepEqual(parseRecoveryResult(result,terms),result);
 assert.equal(parseRecoveryResult({...result,duplicate_request:true},terms).duplicate_request,true);
 assert.deepEqual(parseRecoveryResult({status:"pin_rejected"},terms),{status:"pin_rejected"});
 assert.equal(parseRecoveryResult({status:"pin_limited",retry_after_seconds:60},terms).retry_after_seconds,60);
 for(const v of [{...result,order_id:b},{...result,request_id:a},{...result,total_satang:12301},{...result,duplicate_request:null},{status:"pin_limited",retry_after_seconds:61}])assert.throws(()=>parseRecoveryResult(v,terms));
});
const read=(path)=>readFileSync(new URL("../../"+path,import.meta.url),"utf8");
test("recovery is independently scoped, dormant and uses canonical void without rebinding",()=>{
 const sql=read("docs/ops/pos118-unpaid-recovery-schema-candidate.sql");
 assert.match(sql,/pos118_order_session_scope_v1\(p_session,true\)/);
 assert.match(sql,/pos118_lock_order_scope_v1\(p_session,true\)/);
 assert.match(sql,/prior_session\.expires_at<=statement_timestamp\(\)/);
 assert.match(sql,/for update nowait/);
 assert.match(sql,/pos118_prelock_table_v1\(p_order,e\.shift_id,null\)/);
 assert.match(sql,/public\.pos118_unpaid_void_v1\(p_session,o\.id\)/);
 assert.match(sql,/pos118_refund_pin_limits_v1/);
 assert.match(sql,/revoke all on app\.pos118_unpaid_recovery_audit_v1 from public,anon,authenticated,service_role/);
 assert.doesNotMatch(sql,/update public\.orders/);
 const api=read("apps/backoffice-web/src/app/api/pos/pos118-unpaid-recovery/route.ts");
 assert.match(api,/POS118_UNPAID_RECOVERY_ENABLED!=="true"/);
 assert.match(api,/isPos118TakeawayTarget\(scope\)/);
 assert.match(api,/pos118RecoveryKey\(scope\)/);
 assert.match(api,/p_session:s\.id/);
 assert.match(api,/requirePermission\(scope,"sales:list:view"\)/);
 const ui=read("apps/backoffice-web/src/components/pos-preview/pos118-unpaid-recovery.tsx");
 assert.match(ui,/sessionStorage\.setItem\(key,JSON\.stringify\(terms\)\)/);
 assert.match(ui,/manager_pin:managerPin/);
 assert.doesNotMatch(ui,/sessionStorage\.setItem\([^\n]*pin/i);
});

test("canonical stock and statement kitchen guards target exact stamped orders and preserve baseline",()=>{
 const guard=read("docs/ops/pos118-canonical-bypass-guard-schema-candidate.sql");
 const fixture=read("docs/sql/tests/pos118-canonical-bypass-fixture.sql");
 assert.match(guard,/2561fc85d464351674ca8b5869f80bd7/);
 assert.match(guard,/6c5b46fddc05fbd5d312f5f05ed0f511/);
 assert.match(guard,/v_order\.device_code='POS-118' and v_order\.metadata \? 'pos118_order_v1'/);
 assert.match(guard,/o\.device_code='POS-118' and o\.metadata \? 'pos118_order_v1'/);
 assert.match(guard,/for update nowait/);
 assert.match(guard,/then continue; end if;/);
 assert.doesNotMatch(guard,/disable trigger/i);
 assert.match(fixture,/AFTER INSERT ON public\.order_items REFERENCING NEW TABLE AS new_order_items FOR EACH STATEMENT/);
});
