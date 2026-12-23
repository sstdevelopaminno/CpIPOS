import { getPrimarySupabaseServiceClient } from "@/lib/supabase-admin";
import { POS118_PRINT_SCOPE, POS118_PRINT_PROFILE_IDS } from "./pos118-checkout-print-status";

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
export function canDeliverPos118PrivateProfile(profileId: string | null, joined: PrivateClaimProfile | PrivateClaimProfile[] | null, agent: PrivateClaimAgent): boolean {
  if (!isPos118PrivateProfile(profileId)) return true;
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
      .select("id,status")
      .eq("id", agent.id)
      .eq("tenant_id", agent.tenant_id)
      .eq("branch_id", agent.branch_id)
      .eq("device_code", agent.device_code)
      .eq("api_key_hash", agent.api_key_hash)
      .eq("status", "active");
    const { data, error } = await (signal ? query.abortSignal(signal) : query).maybeSingle();
    return !error && data?.id === agent.id && data.status === "active" && !signal?.aborted;
  } catch {
    return false;
  }
}
