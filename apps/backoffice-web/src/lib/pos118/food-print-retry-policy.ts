/** Classify trusted print_jobs rows, not client-supplied print attributes.
 * The caller supplies the fixed POS118 target; never infer it from the caller's
 * device because a same-branch manager can reprint from another terminal. */
type PrintIdentity = {
  tenant_id: string;
  branch_id: string;
  idempotency_key?: unknown;
  metadata?: unknown;
  payload_json?: unknown;
};
type TargetScope = {tenant_id: string; branch_id: string; device_code: string};
function record(value: unknown): Record<string, unknown> {
  return value && typeof value === "object" && !Array.isArray(value)
    ? value as Record<string, unknown> : {};
}
/** The direct-food key is stable even if a worker changes print metadata.
 * Fall back to the dedicated source or document + exact device marker. */
export function isPos118FoodPrintJob(job: PrintIdentity, target: TargetScope): boolean {
  if (job.tenant_id !== target.tenant_id || job.branch_id !== target.branch_id) return false;
  const meta = record(job.metadata), payload = record(job.payload_json);
  return (typeof job.idempotency_key === "string" && job.idempotency_key.startsWith("pos118-direct-food:"))
    || meta.request_source === "pos118_direct_food_confirm"
    || (meta.routing_runtime_device_code === target.device_code &&
      (meta.document_type === "food_order" || payload.document_type === "food_order"));
}
