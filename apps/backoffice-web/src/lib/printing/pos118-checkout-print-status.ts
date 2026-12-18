// Temporary supervised pilot: restrict both client display and server reads to one POS.
export const POS118_PRINT_SCOPE = {
  tenant_id: "81c69db0-930a-4312-9319-80fcf61b4449",
  branch_id: "98845064-c288-42ad-bf7c-80185e40c90b",
  device_code: "POS-118",
  printer_id: "684da171-58d4-40b8-a298-74bc14676693"
} as const;

export function isPos118PrintScope(scope: { tenant_id?: string | null; branch_id?: string | null; device_code?: string | null }): boolean {
  return scope.tenant_id === POS118_PRINT_SCOPE.tenant_id &&
    scope.branch_id === POS118_PRINT_SCOPE.branch_id &&
    scope.device_code === POS118_PRINT_SCOPE.device_code;
}

export type Pos118Document = "receipt" | "notice";
export type Pos118PrintStatus = "waiting" | "pending" | "printing" | "sent" | "failed" | "unknown";
export type Pos118JobState = { id: string; status: string; copy_count?: string | number | null };

export const POS118_UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
export const POS118_MAX_JOBS = 8;

export function getPos118PrintStatus(jobs: Pos118JobState[], expectedIds: string[] | null): Pos118PrintStatus {
  // Never treat a drawer pulse, missing/deferred job, or partial set of copies as a sent document.
  if (jobs.length === 0) return "waiting";
  if (jobs.some(job => ["failed", "cancelled", "canceled"].includes(job.status))) return "failed";
  if (jobs.some(job => job.status === "printing")) return "printing";
  if (jobs.some(job => ["pending", "retrying"].includes(job.status))) return "pending";
  if (jobs.some(job => job.status !== "printed")) return "unknown";
  if (expectedIds && expectedIds.some(id => !jobs.some(job => job.id === id))) return "waiting";
  const copyCounts = jobs.map(job => Number(job.copy_count ?? 1));
  if (copyCounts.some(n => !Number.isInteger(n) || n < 1 || n > POS118_MAX_JOBS)) return "unknown";
  return jobs.length >= Math.max(...copyCounts) ? "sent" : "waiting";
}
