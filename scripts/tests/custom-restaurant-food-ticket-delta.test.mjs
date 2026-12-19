import test from "node:test";
import assert from "node:assert/strict";
import { calculateFoodTicketDelta as delta, foodTicketReplayDecision } from "../../apps/backoffice-web/src/lib/custom-restaurant/food-ticket-delta.ts";

const item = { productId: "menu-1", name: "ก๋วยเตี๋ยว", priceKind: "normal", portions: [{ ingredientId: "noodle", name: "เส้นเล็ก", quantity: 1 }], note: "", quantity: 1 };
test("first confirmation, no-change repeat and additions only", () => {
  assert.equal(delta([], [item]).additions[0].quantity, 1);
  assert.deepEqual(delta([item], [{ ...item }]), { additions: [], cancellations: [] });
  const next = delta([item], [{ ...item, quantity: 3 }]);
  assert.equal(next.additions[0].quantity, 2);
  assert.equal(next.cancellations.length, 0);
});
test("removals and modified servings explicitly cancel previous items", () => {
  assert.equal(delta([{ ...item, quantity: 3 }], [item]).cancellations[0].quantity, 2);
  const modified = delta([item], [{ ...item, priceKind: "special", note: "ไม่ใส่ผัก" }]);
  assert.equal(modified.additions[0].priceKind, "special");
  assert.equal(modified.cancellations[0].priceKind, "normal");
});
test("duplicate lines aggregate; ingredient ordering and labels do not silently generate another ticket", () => {
  const two = { ...item, portions: [...item.portions, { ingredientId: "rice", name: "เส้นหมี่", quantity: 1 }] };
  const reordered = { ...two, name: "ชื่อเมนูใหม่", portions: [...two.portions].reverse().map(p => ({ ...p, name: p.name + " ใหม่" })) };
  assert.deepEqual(delta([two, two], [{ ...reordered, quantity: 2 }]), { additions: [], cancellations: [] });
  assert.throws(() => delta([], [{ ...item, quantity: 0 }]));
  assert.throws(() => delta([], [{ ...item, portions: [...item.portions, ...item.portions] }]));
});
test("uncertain spools never silently replay", () => {
  assert.equal(foodTicketReplayDecision("pending"), "reuse");
  assert.equal(foodTicketReplayDecision("printed"), "reuse");
  for (const status of ["failed", "unknown", "cancelled", ""]) assert.equal(foodTicketReplayDecision(status), "operator_review_required");
});
