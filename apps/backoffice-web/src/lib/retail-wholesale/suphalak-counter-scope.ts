// UI rollout only. Existing session, feature, inventory and checkout authorization
// remain authoritative. Full IDs verified against the active store/branch.
export function isSuphalakCounterScope(tenantId: unknown, branchId: unknown): boolean {
  return tenantId === "5abc8248-7218-43fa-8e93-a3c64b74b81e" &&
    branchId === "deb0edfd-28eb-4e4f-ac2b-b31521818f71";
}

export function containsThaiProductText(value: string): boolean {
  return /[\u0e01-\u0e3a\u0e40-\u0e4e]/u.test(value);
}
