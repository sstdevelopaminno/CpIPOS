// Supervised Custom pilot: authenticated shop + branch only; device entitlement still comes from the existing session.
export const HUA_ORIENTATION_TENANT = "81c69db0-930a-4312-9319-80fcf61b4449";
export const HUA_ORIENTATION_BRANCH = "98845064-c288-42ad-bf7c-80185e40c90b";
export type PosOrientation = "landscape" | "portrait";
export function huaOrientationScopeKey(session: { tenant_id?: string | null; branch_id?: string | null; device_id?: string | null; device_code?: string | null; role?: string | null }): string | null {
  if (session.tenant_id !== HUA_ORIENTATION_TENANT || session.branch_id !== HUA_ORIENTATION_BRANCH ||
      !session.device_id?.trim() || !session.device_code?.trim() || (session.role ?? "").trim().toLowerCase() === "kitchen") return null;
  return `cpipos:hua-orientation:v1:${session.tenant_id}:${session.branch_id}:${session.device_id}`;
}
export function parsePosOrientation(value: unknown): PosOrientation {
  return value === "portrait" ? "portrait" : "landscape";
}
export function supportsPortrait(width: number, height: number, physicalPortrait: boolean | null = null): boolean {
  return width >= 320 && height > 0 && (physicalPortrait === true || (physicalPortrait === null && height >= 480 && height > width));
}
