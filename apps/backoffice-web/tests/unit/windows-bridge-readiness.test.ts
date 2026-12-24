import { describe, expect, it } from "vitest";
import { isWindowsBridgeReady, isWindowsBridgeTokenRejection, WindowsBridgeTokenRejectedError } from "@/lib/printing/windows-bridge-readiness";

const valid = { bridge_health_url: "http://127.0.0.1:3210/health", bridge_token: "synthetic-token" };
describe("native Windows bridge readiness", () => {
  it("accepts the existing legacy runtime and an explicitly running bridge", () => {
    expect(isWindowsBridgeReady(valid)).toBe(true);
    expect(isWindowsBridgeReady({ ...valid, native_bridge_available: true })).toBe(true);
  });
  it("rejects a runtime whose own listener failed to start, even with credentials", () => {
    expect(isWindowsBridgeReady({ ...valid, native_bridge_available: false })).toBe(false);
  });
  it("rejects browser/no runtime and missing or blank credentials", () => {
    expect(isWindowsBridgeReady(null)).toBe(false);
    expect(isWindowsBridgeReady({ ...valid, bridge_token: "" })).toBe(false);
    expect(isWindowsBridgeReady({ ...valid, bridge_token: " " })).toBe(false);
    expect(isWindowsBridgeReady({ bridge_health_url: valid.bridge_health_url })).toBe(false);
  });
  it.each(["https://127.0.0.1:3210/health", "http://localhost:3210/health",
    "http://127.0.0.1:3211/health", "http://127.0.0.1:3210/print",
    "http://remote.invalid:3210/health", "http://127.0.0.1:3210/health?q=x",
    "http://u:p@127.0.0.1:3210/health", "http://127.0.0.1:3210/health#x", "invalid"])("rejects unsafe bridge %s", (bridge_health_url) => {
    expect(isWindowsBridgeReady({ ...valid, bridge_health_url })).toBe(false);
  });
});

describe("token rejection classification", () => {
  it("distinguishes explicit authentication rejection from ambiguous spool or network failures", () => {
    expect(isWindowsBridgeTokenRejection(401, "bridge_token_required")).toBe(true);
    expect(isWindowsBridgeTokenRejection(403, "bridge_token_required")).toBe(false);
    expect(isWindowsBridgeTokenRejection(401, "other")).toBe(false);
    expect(isWindowsBridgeTokenRejection(500, "bridge_token_required")).toBe(false);
    expect(isWindowsBridgeTokenRejection(401, undefined)).toBe(false);
    expect(new WindowsBridgeTokenRejectedError().message).toBe("Missing or invalid CpIPOS bridge token.");
  });
});
