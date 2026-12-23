import { fail } from "@/lib/http";
import { POS118_QA62_CLAIM_PATH } from "@/lib/printing/pos118-qa62-claim-scope";
import { POST as claim } from "../claim/route";

// Must never fall back to the general claim route if the scoped path is rewritten.
export async function POST(req: Request) {
  if (new URL(req.url).pathname !== POS118_QA62_CLAIM_PATH) {
    return fail("qa62_scope_denied", "Scoped claim route unavailable.", 403);
  }
  return claim(req);
}
