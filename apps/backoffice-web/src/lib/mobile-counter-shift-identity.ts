/** Mobile counter shifts must belong to the same employee, session and device.
 * Never adopt a previous session's shift or a shift from the primary cashier. */
export function mobileCounterShiftOwned(
  row: {device_code:unknown;opened_by:unknown;metadata:unknown},
  session:{id:string;user_id:string;device_code:string|null|undefined}
):boolean {
  const m=row.metadata;
  if(!m||typeof m!=="object"||Array.isArray(m)||!session.device_code)return false;
  const metadata=m as Record<string,unknown>;
  return row.device_code===session.device_code&&row.opened_by===session.user_id&&
    metadata.opened_via==="mobile_counter_pilot"&&metadata.session_id===session.id;
}
