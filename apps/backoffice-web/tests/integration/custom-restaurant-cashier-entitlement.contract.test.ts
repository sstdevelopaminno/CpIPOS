import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import { describe, expect, it } from "vitest";

const source = (path: string) => readFileSync(resolve(process.cwd(), path), "utf8");

describe("CUSTOM restaurant cashier entitlement wiring", () => {
  it("uses the same explicit contract decision at register entry and server feature gate", () => {
    const entry = source("src/lib/server/pos-entry-access-service.ts");
    const gate = source("src/lib/feature-gate.ts");
    expect(entry).toContain("!isCustomCashierModeEnabled(rawModes) && !isCustomRestaurantCashierModeEnabled(rawModes)");
    expect(entry).toContain('["active","trial"].includes(contract.status)');
    expect(entry).toContain('String(plan.data?.code??"").toLowerCase()!=="custom"');
    expect(entry).toContain("row.is_enabled===false");
    expect(gate).toContain("if (!await contractAllowsAccess(contract)) {");
    expect(gate).toContain("!enabled && !tenantOverride && !branchOverride");
    expect(gate).toContain("hasCustomSalesModeFeatureGrant(packageLookup.data?.code, contract?.metadata?.sales_modes, featureCode)");
  });
  it("applies the restaurant cashier grant to the client snapshot without overriding IT denials", () => {
    const api = source("src/app/api/pos/features/route.ts");
    expect(api).toContain("isCustomRestaurantCashierModeEnabled(metadata.sales_modes)");
    expect(api).toContain("if (tenantOverrides.has(feature) || branchOverrides.has(feature)) continue;");
    expect(api).toContain('hasCustomSalesModeFeatureGrant("custom", metadata.sales_modes, feature)');
    expect(api).toContain("salesModes.dine_in && isDineInLinkedFeature(feature)");
  });
});
