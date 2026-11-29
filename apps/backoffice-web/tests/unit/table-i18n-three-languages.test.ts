import { describe, expect, it } from "vitest";
import { getTableUiText, getTableStatusLabel, getTableShapeLabel, getFloorObjectTypeLabel } from "../../src/components/tables/table-i18n";

describe("table management language coverage", () => {
  it("keeps identical dictionary keys and translates every Lao label", () => {
    const th = getTableUiText("th");
    const en = getTableUiText("en");
    const lo = getTableUiText("lo");
    expect(Object.keys(lo).sort()).toEqual(Object.keys(th).sort());
    expect(Object.keys(lo).sort()).toEqual(Object.keys(en).sort());
    for (const label of Object.values(lo)) {
      if (typeof label === "string") {
        expect(label).toMatch(/[\u0e80-\u0eff]/);
        expect(label).not.toMatch(/[\u0e00-\u0e7f]/);
      }
    }
    expect(lo.deleteTableConfirm("A-01")).toContain("A-01");
    expect(lo.total(2, 3, 4)).toMatch(/2.*3.*4/);
  });
  it("localizes stable table status, shape and floor-object codes", () => {
    expect(getTableStatusLabel("en", "available")).toBe("Available");
    expect(getTableStatusLabel("th", "available")).toBe("ว่าง");
    expect(getTableStatusLabel("lo", "available")).toBe("ຫວ່າງ");
    expect(getTableShapeLabel("lo", "circle")).toBe("ວົງມົນ");
    expect(getFloorObjectTypeLabel("lo", "entrance")).toBe("ທາງເຂົ້າ");
  });
});
