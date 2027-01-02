/**
 * Per-mounted-display in-memory response validator. Never persists POS state
 * or sends a tag after failed reads; the server still authorizes every poll.
 */
export function createNativeDisplayResponseReader<T>() {
  let previous: { tag: string; body: T } | null = null;
  const reset = () => { previous = null; };

  const request = (forceRefresh: boolean): {
    headers: Record<string, string> | undefined;
    sentTag: string | null;
  } => {
    if (forceRefresh) return { headers: { "x-customer-display-refresh": "1" }, sentTag: null };
    if (!previous) return { headers: undefined, sentTag: null };
    return { headers: { "x-cpipos-display-state-tag": previous.tag }, sentTag: previous.tag };
  };

  const read = async (response: Response, sentTag: string | null): Promise<T> => {
    try {
      if (!response.ok || response.headers.get("x-pos-customer-display-cache") === "stale") {
        throw new Error("customer_display_native_response_unavailable");
      }
      const tag = response.headers.get("x-cpipos-display-state-tag");
      const body: unknown = await response.json();
      if (response.headers.get("x-cpipos-display-state-unchanged") === "1") {
        const marker = body as { data?: { unchanged?: unknown }; error?: unknown } | null;
        if (!previous || !sentTag || tag !== sentTag || previous.tag !== sentTag ||
            marker?.data?.unchanged !== true || marker.error !== null) {
          throw new Error("customer_display_native_invalid_state_tag");
        }
        return previous.body;
      }
      // A legacy server's full response remains compatible. No tag means
      // there is nothing that a later response can safely revalidate.
      previous = tag && /^[0-9a-f]{64}$/.test(tag) ? { tag, body: body as T } : null;
      return body as T;
    } catch (error) {
      reset();
      throw error;
    }
  };

  return { request, read, reset };
}
