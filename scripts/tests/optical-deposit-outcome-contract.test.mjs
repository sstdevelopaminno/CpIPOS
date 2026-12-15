import test from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";

const source = readFileSync(new URL("../../apps/backoffice-web/src/app/api/pos/optical/deposits/route.ts", import.meta.url), "utf8");
const boundary = source.indexOf('rpc("optical_open_with_deposit_due_v1"');

test("Optical deposit labels only explicit pre-RPC rejections", () => {
  assert.ok(boundary > 0);
  assert.match(source, /response\.headers\.set\("X-Optical-Transaction-State","not-started"\)/);
  const before = source.slice(0, boundary);
  for (const code of [
    "optical_origin_denied", "optical_payment_content_type",
    "optical_finance_currency_not_ready", "optical_finance_disabled",
    "optical_atomic_payment_invalid", "optical_due_date_required",
    "optical_transfer_manager_required", "optical_transfer_proof_required"
  ]) {
    assert.ok(before.includes('return rejectBeforeTransaction("' + code + '"'), code);
  }
  assert.doesNotMatch(source.slice(boundary), /rejectBeforeTransaction\(|X-Optical-Transaction-State|not-started/);
});

test("Optical deposit RPC rejection, missing confirmation and unexpected failures stay ambiguous", () => {
  assert.ok(boundary > 0);
  const after = source.slice(boundary);
  for (const code of ["optical_atomic_deposit_rejected", "optical_atomic_receipt_unavailable", "optical_atomic_deposit_failed"]) {
    assert.ok(after.includes('return fail("' + code + '"'), code);
  }
  assert.match(after, /if\(error instanceof PosGuardError\)return fail\(error\.code,error\.message,error\.status\)/);
  assert.match(after, /duplicate_request:result\.duplicate_request===true/);
});
