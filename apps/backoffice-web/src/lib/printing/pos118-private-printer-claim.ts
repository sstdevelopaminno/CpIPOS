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
