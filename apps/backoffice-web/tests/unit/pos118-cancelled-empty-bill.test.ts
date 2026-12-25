import { describe, expect, it } from "vitest";
import { classifyPos118CancelledEmptyBill } from "../../src/lib/pos/pos118-cancelled-empty-bill";
const session = { id: "cancelled-session", table_id: "table", order_id: null, status: "cancelled" };
const base = { exactScope: true, session, selected: { id: "table", active_session_id: session.id },
  requestedTableId: "table", hasOrderEvidence: false, fresh: true, hasLocalWork: false };
describe("POS118 cancelled empty bill reconciliation", () => {
  it("returns an empty cancelled session to the table browser", () => {
    expect(classifyPos118CancelledEmptyBill(base)).toBe("return_to_tables");
    expect(classifyPos118CancelledEmptyBill({ ...base, selected: { id: "table", active_session_id: null } })).toBe("return_to_tables");
  });
  it("never treats cached, out-of-order, or foreign table data as current", () => {
    expect(classifyPos118CancelledEmptyBill({ ...base, fresh: false })).toBe("ignore");
    expect(classifyPos118CancelledEmptyBill({ ...base, selected: { id: "table", active_session_id: "new-session" } })).toBe("ignore");
    expect(classifyPos118CancelledEmptyBill({ ...base, selected: { id: "other", active_session_id: session.id } })).toBe("ignore");
    expect(classifyPos118CancelledEmptyBill({ ...base, session: { ...session, table_id: "other" } })).toBe("ignore");
    expect(classifyPos118CancelledEmptyBill({ ...base, selected: null })).toBe("ignore");
  });
  it("preserves local drafts, ambiguous submissions and payment overlays for review", () => {
    expect(classifyPos118CancelledEmptyBill({ ...base, hasLocalWork: true })).toBe("review");
  });
  it("does not change other shops, live bills, or cancellation with financial/order evidence", () => {
    expect(classifyPos118CancelledEmptyBill({ ...base, exactScope: false })).toBe("normal");
    for (const status of ["open", "ordering", "pending_payment", "closed"]) {
      expect(classifyPos118CancelledEmptyBill({ ...base, session: { ...session, status } })).toBe("normal");
    }
    expect(classifyPos118CancelledEmptyBill({ ...base, session: { ...session, order_id: "order" } })).toBe("normal");
    expect(classifyPos118CancelledEmptyBill({ ...base, hasOrderEvidence: true })).toBe("normal");
  });
});
