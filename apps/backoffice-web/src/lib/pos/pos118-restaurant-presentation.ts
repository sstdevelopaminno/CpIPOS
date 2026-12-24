import { POS118_CHOICE_SCOPE } from "./pos118-existing-choice";

// Customer QR has no POS device identity; the resolved server tenant/branch is authoritative.
export function isPos118RestaurantBranch(scope: {tenant_id?: string | null; branch_id?: string | null}) {
  return scope.tenant_id === POS118_CHOICE_SCOPE.tenant_id && scope.branch_id === POS118_CHOICE_SCOPE.branch_id;
}
