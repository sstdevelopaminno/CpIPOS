import { strict as assert } from "node:assert";
import { describe, it } from "vitest";
import { nativeCustomerDisplayResponse } from "../../src/lib/server/customer-display-native-response";
import { createNativeDisplayResponseReader } from "../../src/lib/customer-display-native-revalidation";

const scope = ["tenant-a", "branch-a", "session-a", "device-a"];
const data = { orientation: "auto", channel: "device-a", device_id: "a", device_code: null,
  data: { payload: { version: 2, phase: "cart", total_amount: 99, store_logo_url: "data:image/png;base64," + "a".repeat(14_000) } } };
type Body = { data: typeof data; error: null };
const make = (request?: Request, nextData: unknown = data, nextScope = scope, stale = false) =>
  nativeCustomerDisplayResponse({ request, scope: nextScope, data: nextData, stale });
const req = (headers?: Record<string, string>) => new Request("https://example.test/api/pos/customer-display/v2/native-state", { headers });

describe("native Customer Display private state revalidation", () => {
  it("preserves the full legacy response and sends a small opt-in response only for the exact unchanged state", async () => {
    const reader = createNativeDisplayResponseReader<Body>();
    const first = make();
    const bytes = (await first.clone().text()).length;
    const full = await reader.read(first, null);
    assert.deepEqual(full, { data, error: null });
    assert.equal(first.headers.get("cache-control"), "private, no-store");
    const poll = reader.request(false);
    assert.ok(poll.sentTag);
    const unchanged = make(req(poll.headers));
    assert.equal(unchanged.headers.get("x-cpipos-display-state-unchanged"), "1");
    assert.ok((await unchanged.clone().text()).length < bytes / 10);
    assert.deepEqual(await reader.read(unchanged, poll.sentTag), full);
    assert.equal(make(req()).headers.get("x-cpipos-display-state-unchanged"), null);
  });

  it("cannot reuse a tag across authoritative tenant, branch, session, channel or changed display state", async () => {
    const reader = createNativeDisplayResponseReader<Body>();
    await reader.read(make(), null);
    const poll = reader.request(false);
    for (let i = 0; i < scope.length; i += 1) {
      const changed = [...scope];
      changed[i] += "-other";
      const r = make(req(poll.headers), data, changed);
      assert.equal(r.headers.get("x-cpipos-display-state-unchanged"), null);
      assert.notEqual(r.headers.get("x-cpipos-display-state-tag"), poll.sentTag);
    }
    for (const changed of [
      { ...data, orientation: "landscape" },
      { ...data, data: { payload: { ...data.data.payload, total_amount: 100 } } },
      { ...data, data: { payload: { ...data.data.payload, phase: "paid" } } },
      { ...data, data: { payload: { ...data.data.payload, store_logo_url: null } } },
      { ...data, data: null },
    ]) {
      const r = make(req(poll.headers), changed);
      assert.equal(r.headers.get("x-cpipos-display-state-unchanged"), null);
      assert.deepEqual(await r.json(), { data: changed, error: null });
    }
  });

  it("always sends a full response for a wake/force refresh and never validates stale data", async () => {
    const reader = createNativeDisplayResponseReader<Body>();
    await reader.read(make(), null);
    const normal = reader.request(false);
    const force = reader.request(true);
    assert.equal(force.sentTag, null);
    assert.equal(force.headers?.["x-customer-display-refresh"], "1");
    const full = make(req({ ...normal.headers, ...force.headers }));
    assert.equal(full.headers.get("x-cpipos-display-state-unchanged"), null);
    assert.deepEqual(await full.json(), { data, error: null });
    const stale = make(req(normal.headers), data, scope, true);
    assert.equal(stale.headers.get("x-cpipos-display-state-tag"), null);
    assert.equal(stale.headers.get("x-cpipos-display-state-unchanged"), null);
    stale.headers.set("x-pos-customer-display-cache", "stale");
    await assert.rejects(reader.read(stale, normal.sentTag));
    assert.equal(reader.request(false).sentTag, null);
  });

  it("rejects unmatched, malformed and unsolicited unchanged replies without returning previous state", async () => {
    const reader = createNativeDisplayResponseReader<Body>();
    await reader.read(make(), null);
    const poll = reader.request(false);
    const invalid = make(req(poll.headers));
    invalid.headers.set("x-cpipos-display-state-tag", "0".repeat(64));
    await assert.rejects(reader.read(invalid, poll.sentTag));
    assert.equal(reader.request(false).sentTag, null);
    await assert.rejects(reader.read(make(req(poll.headers)), poll.sentTag));
    await reader.read(make(), null);
    const current = reader.request(false);
    await assert.rejects(reader.read(new Response(JSON.stringify({ data: { unchanged: false }, error: null }), {
      headers: { "x-cpipos-display-state-unchanged": "1", "x-cpipos-display-state-tag": current.sentTag! }
    }), current.sentTag));
  });

  it("forgets cached state on auth/device/error, supports legacy servers and isolates independent mounts", async () => {
    const reader = createNativeDisplayResponseReader<Body>();
    for (const status of [401, 403, 409, 500, 504]) {
      await reader.read(make(), null);
      const poll = reader.request(false);
      await assert.rejects(reader.read(new Response(null, { status }), poll.sentTag));
      assert.equal(reader.request(false).sentTag, null);
    }
    assert.deepEqual(await reader.read(Response.json({ data, error: null }), null), { data, error: null });
    assert.equal(reader.request(false).sentTag, null);
    await reader.read(make(), null);
    const second = createNativeDisplayResponseReader<Body>();
    assert.equal(second.request(false).sentTag, null);
    reader.reset();
    assert.equal(reader.request(false).sentTag, null);
  });
});
