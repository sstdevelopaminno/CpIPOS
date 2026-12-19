import { describe, expect, it } from "vitest";
import { readFileSync } from "node:fs";
import { fitFloorViewport, getFloorBounds } from "../../src/components/tables/floor-view-fit";
import { isHuaTableBranch } from "../../src/components/tables/floor-table-label";

const bounds = { minX: 37.63, minY: 0, maxX: 781.69, maxY: 520.45 };

describe("Hua dine-in sales floor", () => {
  it.each([[600, 650], [1000, 420], [360, 500]])("fits all saved geometry in a %sx%s viewport", (width, height) => {
    const result = fitFloorViewport(bounds, width, height)!;
    expect(result.pan.x + bounds.minX * result.zoom).toBeGreaterThanOrEqual(11.99);
    expect(result.pan.y + bounds.minY * result.zoom).toBeGreaterThanOrEqual(11.99);
    expect(result.pan.x + bounds.maxX * result.zoom).toBeLessThanOrEqual(width - 11.99);
    expect(result.pan.y + bounds.maxY * result.zoom).toBeLessThanOrEqual(height - 11.99);
  });
  it("honors counter rotation and does not mutate coordinates", () => {
    const shape = { position_x: 10, position_y: 20, width: 100, height: 40, rotation: 90 };
    const rotationBounds = getFloorBounds([shape])!;
    expect(rotationBounds.minX).toBeCloseTo(40);
    expect(rotationBounds.maxX).toBeCloseTo(80);
    expect(rotationBounds.minY).toBeCloseTo(-10);
    expect(rotationBounds.maxY).toBeCloseTo(90);
    expect(shape).toEqual({ position_x: 10, position_y: 20, width: 100, height: 40, rotation: 90 });
    expect(getFloorBounds([])).toBeNull();
  });
  it("limits the compact sales UI to the two Hua branches", () => {
    expect(isHuaTableBranch("46b17f9d-af09-4a2c-ab0c-578277b92476")).toBe(true);
    expect(isHuaTableBranch("98845064-c288-42ad-bf7c-80185e40c90b")).toBe(true);
    expect(isHuaTableBranch("other-branch")).toBe(false);
    expect(isHuaTableBranch(undefined)).toBe(false);
  });
  it("keeps branch identity from authenticated POS scope and only hides sales footer", () => {
    const route = readFileSync(new URL("../../src/app/api/pos/tables/route.ts", import.meta.url), "utf8");
    const canvas = readFileSync(new URL("../../src/components/tables/floor-plan-canvas.tsx", import.meta.url), "utf8");
    const browser = readFileSync(new URL("../../src/components/pos/pos-table-browser.tsx", import.meta.url), "utf8");
    expect(route).toContain("isHuaTableBranch(auth.branchId)");
    expect(route).toContain("branch_id: auth.branchId!");
    expect(canvas).toContain("!compactSales ?");
    expect(browser).toContain("compactSales={huaSales}");
    expect(browser).toContain("getFloorTableLabel(table, lang).primary");
  });
});
