import { createHash } from "node:crypto";

/**
 * A private, opt-in wire optimization. Call only after the normal POS guard,
 * feature check, scoped read and verified display branding have completed.
 * The tag is not authorization and is never a replacement for those checks.
 */
export function nativeCustomerDisplayResponse(options: {
  request?: Request;
  scope: readonly string[];
  data: unknown;
  stale: boolean;
}): Response {
  const { request, scope, data, stale } = options;
  const headers = new Headers({
    "Cache-Control": "private, no-store",
    "Content-Type": "application/json"
  });
  // Match the existing ok() envelope, but serialize only once for the hash
  // and full response. Include authoritative scope (including the session).
  const body = JSON.stringify({ data, error: null });
  if (!stale) {
    const tag = createHash("sha256")
      .update(JSON.stringify(scope))
      .update("\0")
      .update(body)
      .digest("hex");
    headers.set("x-cpipos-display-state-tag", tag);
    if (request?.headers.get("x-customer-display-refresh") !== "1" &&
        request?.headers.get("x-cpipos-display-state-tag") === tag) {
      headers.set("x-cpipos-display-state-unchanged", "1");
      return new Response(JSON.stringify({ data: { unchanged: true }, error: null }), { headers });
    }
  }
  // Stale data never emits a reusable tag; legacy clients always get the
  // complete existing JSON shape unless they explicitly send a valid tag.
  return new Response(body, { headers });
}
