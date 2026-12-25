// POS-118 only: a historical empty cancellation is not an editable session.
// Other scopes and non-empty / paid / pending bills retain the established flow.
type Session = { id: string; table_id: string; order_id: string | null; status: string };
type Selection = { id: string; active_session_id?: string | null };
export function classifyPos118CancelledEmptyBill(args: {
  exactScope: boolean;
  session: Session | null;
  selected: Selection | null;
  requestedTableId: string;
  hasOrderEvidence: boolean;
  fresh: boolean;
  hasLocalWork: boolean;
}): "normal" | "ignore" | "review" | "return_to_tables" {
  const { exactScope, session, selected, requestedTableId, hasOrderEvidence, fresh, hasLocalWork } = args;
  if (!exactScope || !session || session.status !== "cancelled" ||
      session.order_id || hasOrderEvidence) return "normal";
  if (!fresh || !selected || selected.id !== requestedTableId ||
      session.table_id !== requestedTableId ||
      (selected.active_session_id && selected.active_session_id !== session.id)) return "ignore";
  return hasLocalWork ? "review" : "return_to_tables";
}
