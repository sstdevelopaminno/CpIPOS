// Runtime identity and a usable local bridge are distinct. A failed native
// listener startup must never cause a second window to lease/spool jobs using
// its own token against the process that already owns the port.
// Legacy wrappers without the availability field keep the same behavior.
export type WindowsBridgeRuntime = {
  native_bridge_available?: boolean;
  bridge_health_url?: string;
  bridge_token?: string;
};

export function isWindowsBridgeReady(runtime: WindowsBridgeRuntime | null): boolean {
  if (!runtime || runtime.native_bridge_available === false ||
      typeof runtime.bridge_token !== "string" || !runtime.bridge_token.trim() ||
      typeof runtime.bridge_health_url !== "string") return false;
  try {
    const health = new URL(runtime.bridge_health_url);
    return health.protocol === "http:" && health.hostname === "127.0.0.1" &&
      health.port === "3210" && health.pathname === "/health" &&
      !health.username && !health.password && !health.search && !health.hash;
  } catch {
    return false;
  }
}

// Only a trusted loopback response with this exact status/code proves the
// bridge rejected authentication before touching a physical device.
export function isWindowsBridgeTokenRejection(status: number, code: unknown): boolean {
  return status === 401 && code === "bridge_token_required";
}

export class WindowsBridgeTokenRejectedError extends Error {
  constructor() {
    super("Missing or invalid CpIPOS bridge token.");
    this.name = "WindowsBridgeTokenRejectedError";
  }
}
