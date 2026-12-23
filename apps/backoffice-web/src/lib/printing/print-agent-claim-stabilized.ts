import { agentRuntimeMatchesPrinter } from "@/lib/printing/agent-runtime-routing";
import "server-only";
import { canClaimPos118PrivateProfile, canUsePos118PrivateProfile, canDeliverPos118PrivateProfile, isPos118PrivateProfile, isCurrentPos118PrivateAgent, isCurrentPos118PrivateQrJob, shouldUsePos118GuardedClaim } from "./pos118-private-printer-claim";

import { getPrimarySupabaseServiceClient } from "@/lib/supabase-admin";
import { BoundedTimeoutError, readBoundedTimeoutMs, withAbortableTimeout } from "@/lib/server/bounded-timeout";
import { getPrintExecutionDataPlaneClient } from "@/lib/printing/print-execution-data-plane";

type JsonRecord = Record<string, unknown>;

type PrintAgentForClaim = {
  id: string;
  tenant_id: string;
  branch_id: string;
  device_code: string;
  app_version: string | null;
  api_key_hash?: string;
  metadata?: JsonRecord | null;
};

type PrinterProfileRow = {
  id: string;
  printer_name: string;
  printer_role: "receipt" | "kitchen" | "report";
  connection_type: string;
  ip_address: string | null;
  port: number | null;
  paper_width_mm: 58 | 80;
  enabled: boolean;
  metadata: JsonRecord;
};

type AgentJobRow = {
  id: string;
  tenant_id: string;
  branch_id: string;
  order_id: string | null;
  printer_id: string | null;
  printer_role: "receipt" | "kitchen" | "report";
  connection_type: string;
  status: "pending" | "printing" | "printed" | "failed" | "retrying";
  payload_text: string;
  payload_json: JsonRecord;
  retry_count: number;
  max_retry_count: number;
  last_error: string | null;
  metadata: JsonRecord;
  created_at: string;
  claimed_by_agent_id: string | null;
  claimed_at: string | null;
  claim_expires_at: string | null;
  agent_attempt_id: string | null;
  agent_error_code: string | null;
  printer_profiles: null | PrinterProfileRow | PrinterProfileRow[];
};

type ClaimedAgentJobRow = AgentJobRow & { agent_attempt_id: string };

type CachedPrinterIds = {
  expiresAt: number;
  printerIds: string[];
};

const PRINTER_CONFIG_CACHE_MS = 45_000;
const EMPTY_CLAIM_BACKOFF_MS = 250;
export const PRINT_AGENT_CLAIM_TIMEOUT_MS = readBoundedTimeoutMs("PRINT_AGENT_CLAIM_TIMEOUT_MS", 10_000, 1_000, 30_000);
const printerIdCache = new Map<string, CachedPrinterIds>();
const emptyClaimBackoff = new Map<string, number>();

const PRINTER_SELECT =
  "id,printer_name,printer_role,connection_type,ip_address,port,paper_width_mm,enabled,metadata";
const AGENT_JOB_SELECT =
  "id,tenant_id,branch_id,order_id,printer_id,printer_role,connection_type,status,payload_text,payload_json,retry_count,max_retry_count,last_error,metadata,created_at,claimed_by_agent_id,claimed_at,claim_expires_at,agent_attempt_id,agent_error_code,printer_profiles(id,printer_name,printer_role,connection_type,ip_address,port,paper_width_mm,enabled,metadata)";

function asRecord(value: unknown): JsonRecord {
  return value && typeof value === "object" && !Array.isArray(value) ? (value as JsonRecord) : {};
}

function readStringArray(value: unknown): string[] {
  if (typeof value === "string") return [value.trim()].filter(Boolean);
  if (!Array.isArray(value)) return [];
  return value.map((item) => (typeof item === "string" ? item.trim() : "")).filter(Boolean);
}

function printerMatchesAgent(printer: PrinterProfileRow, agent: PrintAgentForClaim) {
  if (!printer.enabled) return false;
  const metadata = asRecord(printer.metadata);
  const agentMetadata = asRecord(agent.metadata);
  if (!agentRuntimeMatchesPrinter(metadata.target_runtime, agentMetadata.runtime)) return false;
  if (metadata.target_runtime === "windows_native" &&
      String(metadata.windows_device_code ?? "").trim().toUpperCase() !== agent.device_code.toUpperCase()) return false;
  const assignedAgentIds = readStringArray(
    metadata.assigned_agent_id ?? metadata.assigned_agent_ids ?? metadata.agent_id ?? metadata.agent_ids
  );
  const assignedDeviceCodes = readStringArray(
    metadata.agent_device_code ?? metadata.agent_device_codes ?? metadata.device_code ?? metadata.device_codes
  ).map((code) => code.toUpperCase());

  if (assignedAgentIds.length > 0) return assignedAgentIds.includes(agent.id);
  if (assignedDeviceCodes.length > 0) return assignedDeviceCodes.includes(agent.device_code.toUpperCase());
  return true;
}

function leaseSeconds(value: unknown) {
  const parsed = Number(value);
  if (!Number.isFinite(parsed)) return 45;
  return Math.min(300, Math.max(15, Math.trunc(parsed)));
}

function claimLimit(value: unknown) {
  const parsed = Number(value);
  if (!Number.isFinite(parsed)) return 5;
  return Math.min(10, Math.max(1, Math.trunc(parsed)));
}

async function eligiblePrinterIds(agent: PrintAgentForClaim, signal: AbortSignal) {
  const key = `${agent.tenant_id}:${agent.branch_id}:${agent.id}:${agent.device_code.toUpperCase()}`;
  const now = Date.now();
  const cached = printerIdCache.get(key);
  if (cached && cached.expiresAt > now) {
    const permitted = cached.printerIds.filter(id => canClaimPos118PrivateProfile(id, agent));
    const privateId = permitted.find(isPos118PrivateProfile);
    if (!privateId) return permitted;
    // Only the nominated private agent/profile gets a bounded fresh read;
    // every other profile keeps the ordinary cache and idle cadence.
    const { client } = await getPrintExecutionDataPlaneClient(agent.tenant_id, { signal });
    const { data, error } = await client.from("printer_profiles")
      .select(PRINTER_SELECT)
      .eq("id", privateId)
      .eq("tenant_id", agent.tenant_id)
      .eq("branch_id", agent.branch_id)
      .eq("enabled", true)
      .abortSignal(signal)
      .maybeSingle();
    const profile = data as PrinterProfileRow | null;
    const current = !error && profile && profile.id === privateId &&
      canUsePos118PrivateProfile(profile, agent) && printerMatchesAgent(profile, agent);
    return current ? permitted : permitted.filter(id => id !== privateId);
  }

  const { client } = await getPrintExecutionDataPlaneClient(agent.tenant_id, { signal });
  const { data, error } = await client
    .from("printer_profiles")
    .select(PRINTER_SELECT)
    .eq("tenant_id", agent.tenant_id)
    .eq("branch_id", agent.branch_id)
    .eq("enabled", true)
    .abortSignal(signal);
  if (error) {
    if (signal.aborted) throw new BoundedTimeoutError("print_agent_claim_timeout", PRINT_AGENT_CLAIM_TIMEOUT_MS);
    throw new Error(error.message);
  }

  const printerIds = ((data ?? []) as PrinterProfileRow[])
    .filter((printer) => canUsePos118PrivateProfile(printer, agent) && printerMatchesAgent(printer, agent))
    .map((printer) => printer.id);
  printerIdCache.set(key, { expiresAt: now + PRINTER_CONFIG_CACHE_MS, printerIds });
  return printerIds;
}

export async function claimPrintJobsStabilized(
  agent: PrintAgentForClaim,
  input: { limit?: unknown; lease_seconds?: unknown; app_version?: string | null; signal?: AbortSignal }
): Promise<ClaimedAgentJobRow[]> {
  const run = async (signal: AbortSignal) => {
    let printerIds = await eligiblePrinterIds(agent, signal);
    if (printerIds.some(isPos118PrivateProfile) && !(await isCurrentPos118PrivateAgent(agent, signal))) {
      printerIds = printerIds.filter(id => !isPos118PrivateProfile(id));
    }
    if (printerIds.length === 0) return [];

    const backoffKey = `${agent.tenant_id}:${agent.branch_id}:${agent.id}`;
    if ((emptyClaimBackoff.get(backoffKey) ?? 0) > Date.now()) return [];

    const { client } = await getPrintExecutionDataPlaneClient(agent.tenant_id, { signal });
    const claimParams = {
      p_tenant_id: agent.tenant_id,
      p_branch_id: agent.branch_id,
      p_agent_id: agent.id,
      p_printer_ids: printerIds,
      p_limit: claimLimit(input.limit),
      p_lease_seconds: leaseSeconds(input.lease_seconds)
    };
    const claimQuery = shouldUsePos118GuardedClaim(printerIds)
      ? client.rpc("claim_pos118_guarded_print_jobs_v2", claimParams)
      : client.rpc("claim_print_jobs_v2", claimParams);
    const { data: claimedData, error: claimError } = await claimQuery.abortSignal(signal);
    if (claimError) {
      if (signal.aborted) throw new BoundedTimeoutError("print_agent_claim_timeout", PRINT_AGENT_CLAIM_TIMEOUT_MS);
      throw new Error(claimError.message);
    }

    const claimedRows = (claimedData ?? []) as Array<{ job_id: string; agent_attempt_id: string }>;
    const jobIds = claimedRows.map((row) => row.job_id);
    if (jobIds.length === 0) {
      emptyClaimBackoff.set(backoffKey, Date.now() + EMPTY_CLAIM_BACKOFF_MS);
      return [];
    }
    emptyClaimBackoff.delete(backoffKey);

    const nowIso = new Date().toISOString();
    const primary = getPrimarySupabaseServiceClient();

    // Delivering already-leased print jobs is the critical path. Activity
    // telemetry is useful but must never convert a successful claim into a
    // timeout/500 and leave jobs waiting for lease expiry before retry.
    const jobsPromise = client
      .from("print_jobs")
      .select(AGENT_JOB_SELECT)
      .eq("tenant_id", agent.tenant_id)
      .eq("branch_id", agent.branch_id)
      .in("id", jobIds)
      .abortSignal(signal);
    const activityPromise = primary
      .from("print_agents")
      .update({ last_claim_at: nowIso, app_version: input.app_version ?? agent.app_version })
      .eq("id", agent.id)
      .eq("tenant_id", agent.tenant_id)
      .eq("branch_id", agent.branch_id)
      .abortSignal(signal);

    void Promise.resolve(activityPromise).then((activityResult) => {
      if (activityResult.error && !signal.aborted) {
        console.warn("[print-agent] claim telemetry update skipped", {
          agentId: agent.id,
          tenantId: agent.tenant_id,
          branchId: agent.branch_id,
          error: activityResult.error.message
        });
      }
    }).catch((activityError: unknown) => {
      if (!signal.aborted) {
        console.warn("[print-agent] claim telemetry update failed", {
          agentId: agent.id,
          tenantId: agent.tenant_id,
          branchId: agent.branch_id,
          error: activityError instanceof Error ? activityError.message : "unknown"
        });
      }
    });

    const { data: jobs, error: jobsError } = await jobsPromise;
    if (jobsError) {
      if (signal.aborted) throw new BoundedTimeoutError("print_agent_claim_timeout", PRINT_AGENT_CLAIM_TIMEOUT_MS);
      throw new Error(jobsError.message);
    }

    const byId = new Map(((jobs ?? []) as unknown as AgentJobRow[]).map((job) => [job.id, job]));
    const privateAuthorized = !Array.from(byId.values()).some(job => isPos118PrivateProfile(job.printer_id)) ||
      await isCurrentPos118PrivateAgent(agent, signal);
    const deliverable = claimedRows
      .map((row) => {
        const job = byId.get(row.job_id);
        return job && canDeliverPos118PrivateProfile(job.printer_id, job.printer_profiles, agent, job.metadata) && (!isPos118PrivateProfile(job.printer_id) || privateAuthorized) ? { ...job, agent_attempt_id: row.agent_attempt_id } : null;
      })
      .filter((job): job is ClaimedAgentJobRow => Boolean(job));
    if (!deliverable.some(job => isPos118PrivateProfile(job.printer_id))) return deliverable;
    const result = await Promise.all(deliverable.map(async job => await isCurrentPos118PrivateQrJob(job, signal) ? job : null));
    return result.filter((job): job is ClaimedAgentJobRow => Boolean(job));
  };

  if (input.signal) return run(input.signal);
  return withAbortableTimeout(run, PRINT_AGENT_CLAIM_TIMEOUT_MS, "print_agent_claim_timeout");
}
