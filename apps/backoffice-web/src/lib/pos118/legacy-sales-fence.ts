import "server-only";
import { fail } from "@/lib/http";
import { PosGuardError, type PosSessionRow } from "@/lib/pos-session-guard";
import { pos118LegacySalesWriteBlocked } from "./ingredient-price-scope";

/** The exclusive master flag alone denies legacy writes (including incomplete
 * flag rollout). The new cashier requires all four flags; never fall back.
 * No extra database calls, no branch-wide restriction on other terminals. */
export function assertPos118LegacySalesWriteAllowed(session: PosSessionRow): void {
  if (pos118LegacySalesWriteBlocked(session, process.env.POS118_EXCLUSIVE_TAKEAWAY_ENABLED === "true")) {
    throw new PosGuardError("pos118_exclusive_checkout_required", "Use the authorized POS-118 checkout workflow.", 409);
  }
}

/** Preserve existing error behavior for every non-POS118 failure. */
export function pos118LegacySalesFenceResponse(error: unknown) {
  if (error instanceof PosGuardError && error.code === "pos118_exclusive_checkout_required") {
    return fail(error.code, error.message, error.status);
  }
  return null;
}
