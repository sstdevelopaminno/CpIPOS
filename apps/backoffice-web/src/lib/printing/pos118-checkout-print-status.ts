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

// POS-118 has one physical printer for all purposes. Observe only its verified
// GLPrinter 2E:6D profile; never read or wake the disabled alternate profile.
export const POS118_PRINT_PROFILE_IDS = [POS118_PRINT_SCOPE.printer_id] as const;
export const POS118_DEVICE_ID = "03af6b52-18e3-4a55-a480-8d10ba51d354";

export type Pos118Document = "receipt" | "notice" | "kitchen";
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

export function getPos118ProfilePrintStatus(
  jobs: Array<Pos118JobState & { printer_id?: string | null }>,
  expectedIds: string[] | null
): Pos118PrintStatus {
  const profiles = new Set(jobs.map(job => job.printer_id));
  // A mixed or unexpected profile set is ambiguous. Do not combine copy counts
  // across two physical printers or wake an ambiguous spool.
  if (profiles.size > 1 || jobs.some(job => !POS118_PRINT_PROFILE_IDS.some(id => id === job.printer_id))) return "unknown";
  return getPos118PrintStatus(jobs, expectedIds);
}

// Command acknowledgement only, not a sensor or proof of physical opening.
export function getPos118DrawerCommandStatus(events: Array<{ command_status: string | null }>): Pos118PrintStatus {
  if (events.length === 0) return "waiting";
  if (events.length !== 1) return "unknown";
  switch (events[0].command_status) {
    case "queued": return "pending";
    case "sent": return "sent";
    case "failed": return "failed";
    default: return "unknown";
  }
}

/** Order-level snapshot of recorded kitchen tickets, not proof of a new round
 * or physical paper. Check copy counts independently for every ticket. */
export function getPos118KitchenPrintStatus(
  ticketIds: string[],
  jobs: Array<Pos118JobState & { printer_id?: string | null; kitchen_ticket_id?: string | null }>
): Pos118PrintStatus {
  if (ticketIds.length > POS118_MAX_JOBS || new Set(ticketIds).size !== ticketIds.length ||
      jobs.length > POS118_MAX_JOBS * POS118_MAX_JOBS ||
      jobs.some(job => !job.kitchen_ticket_id || !ticketIds.includes(job.kitchen_ticket_id))) return "unknown";
  if (!ticketIds.length) return "waiting";
  const states = ticketIds.map(id =>
    getPos118ProfilePrintStatus(jobs.filter(job => job.kitchen_ticket_id === id), null));
  for (const status of ["failed", "unknown", "printing", "pending", "waiting"] as const) {
    if (states.includes(status)) return status;
  }
  return "sent";
}
