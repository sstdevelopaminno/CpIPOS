import { getPrimarySupabaseServiceClient } from "@/lib/supabase-admin";
import { POS118_PRINT_SCOPE, POS118_PRINT_PROFILE_IDS, POS118_DEVICE_ID } from "./pos118-checkout-print-status";

// The private 49:AE profile is never eligible for any other agent. Apply this
// even to cached printer IDs; reassignment cannot expose a signed table QR to
// a previously eligible agent. No other profile or tenant is altered.
export function canClaimPos118PrivateProfile(profileId: string | null, agent: {
  id: string; tenant_id: string; branch_id: string; device_code: string;
}): boolean {
  if (profileId !== POS118_PRINT_PROFILE_IDS[1]) return true;
  return agent.id === "70ca36ea-cdd6-4b8d-9e9c-bd1f3491fcdd" &&
    agent.tenant_id === POS118_PRINT_SCOPE.tenant_id &&
    agent.branch_id === POS118_PRINT_SCOPE.branch_id &&
    agent.device_code === POS118_PRINT_SCOPE.device_code;
}

type PrivateClaimAgent = Parameters<typeof canClaimPos118PrivateProfile>[1];
type PrivateClaimProfile = { id: string; enabled: boolean; metadata: Record<string, unknown> | null };

// Deployment interlock: install and verify both candidate SQL functions first.
// Explicit server-only configuration, default off; never a client flag.
export function isPos118GuardedClaimEnabled(): boolean {
  return process.env.CPIPOS_POS118_GUARDED_CLAIM_ENABLED === "true";
}

export function shouldUsePos118GuardedClaim(printerIds: readonly string[]): boolean {
  return printerIds.some(isPos118PrivateProfile) && isPos118GuardedClaimEnabled();
}

export function isPos118PrivateProfile(profileId: string | null): boolean {
  return profileId === POS118_PRINT_PROFILE_IDS[1];
}

// Unlike ordinary profiles, the private QA printer requires an explicit,
// exclusive assignment on the current row. Removing that assignment is a
// revocation, not a reason to fall back to branch-wide/device matching.
export function canUsePos118PrivateProfile(profile: PrivateClaimProfile, agent: PrivateClaimAgent): boolean {
  if (!isPos118PrivateProfile(profile.id)) return true;
  if (!canClaimPos118PrivateProfile(profile.id, agent) || !profile.enabled) return false;
  const metadata = profile.metadata ?? {};
  const assigned = metadata.assigned_agent_id ?? metadata.assigned_agent_ids ?? metadata.agent_id ?? metadata.agent_ids;
  const ids = typeof assigned === "string" ? [assigned.trim()] : Array.isArray(assigned) ? assigned.map(value => typeof value === "string" ? value.trim() : "") : [];
  return ids.length === 1 && ids[0] === agent.id && metadata.agent_device_code === POS118_PRINT_SCOPE.device_code;
}

// Use the fresh profile joined into the job read after the claim. If access
// was removed while claiming, withhold the private payload (no automatic
// replay or ACK). An unknown/missing profile also fails closed.
export function canDeliverPos118PrivateProfile(profileId: string | null, joined: PrivateClaimProfile | PrivateClaimProfile[] | null, agent: PrivateClaimAgent, jobMetadata: unknown): boolean {
  if (!isPos118PrivateProfile(profileId)) return true;
  if (!jobMetadata || typeof jobMetadata !== "object" || Array.isArray(jobMetadata)) return false;
  const m = jobMetadata as Record<string,unknown>;
  if (m.request_source === "pos_payment_notice" || ((m.document_type === "payment_notice" || m.routing_purpose === "payment_slip") && m.request_source !== "pos118_verified_payment_notice")) return false;
  const profile = Array.isArray(joined) ? (joined.length === 1 ? joined[0] : null) : joined;
  return !!profile && profile.id === profileId && canUsePos118PrivateProfile(profile, agent);
}


// The process-local authentication cache is not a revocation boundary. Read
// the authoritative primary row for the nominated private printer only, both
// before leasing and immediately before delivery. A rotated key, blocked agent,
// missing row, timeout or lookup failure withholds the private QR payload.
export async function isCurrentPos118PrivateAgent(
  agent: PrivateClaimAgent & { api_key_hash?: string },
  signal?: AbortSignal
): Promise<boolean> {
  if (!canClaimPos118PrivateProfile(POS118_PRINT_PROFILE_IDS[1], agent) || !agent.api_key_hash) return false;
  try {
    const primary = getPrimarySupabaseServiceClient();
    const query = primary.from("print_agents")
      .select("id,status,app_version,metadata,last_seen_at")
      .eq("id", agent.id)
      .eq("tenant_id", agent.tenant_id)
      .eq("branch_id", agent.branch_id)
      .eq("device_code", agent.device_code)
      .eq("device_id", POS118_DEVICE_ID)
      .eq("api_key_hash", agent.api_key_hash)
      .eq("status", "active");
    const { data, error } = await (signal ? query.abortSignal(signal) : query).maybeSingle();
    const age = data ? Date.now()-Date.parse(data.last_seen_at ?? "") : NaN;
    return !error && data?.id === agent.id && data.status === "active" &&
      data.app_version === "1.0.36" && String(data.metadata?.app_version_code) === "61" &&
      data.metadata?.runtime === "android_native_print_agent" && data.metadata?.qa55_receipt_ready === true &&
      Number.isFinite(age) && age >= 0 && age <= 120_000 && !signal?.aborted;
  } catch {
    return false;
  }
}

// A QR or verified notice can become invalid while waiting in the queue. Never
// deliver it on an unavailable authoritative check. This reads one private job.
export async function isCurrentPos118PrivateQrJob(job: {id:string;printer_id:string|null;metadata:unknown}, signal?: AbortSignal) {
  if (!isPos118PrivateProfile(job.printer_id)) return true;
  const m = job.metadata as Record<string,unknown> | null;
  if (!m) return false;
  const notice = m.request_source === "pos118_verified_payment_notice" || m.request_source === "pos_payment_notice" || m.document_type === "payment_notice" || m.routing_purpose === "payment_slip";
  const qr = m.request_source === "pos_table_qr_print" || m.document_type === "table_qr";
  if (!notice && !qr) return true;
  if (!isPos118GuardedClaimEnabled()) return false;
  if (notice && (qr || m.request_source !== "pos118_verified_payment_notice" || m.document_type !== "payment_notice")) return false;
  if (qr && (m.request_source !== "pos_table_qr_print" || m.document_type !== "table_qr")) return false;
  try {
    const query = getPrimarySupabaseServiceClient().rpc(notice ? "is_pos118_verified_notice_job_live" : "is_pos118_table_qr_job_live",{p_job_id:job.id});
    const {data,error} = await (signal ? query.abortSignal(signal) : query);
    return !error && data === true && !signal?.aborted;
  } catch { return false; }
}
