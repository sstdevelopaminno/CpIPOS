import { describe, expect, it } from "vitest";
import { getFloorTableLabel } from "../../src/components/tables/floor-table-label";
import { pos118TableDisplayCode } from "../../src/lib/pos/pos118-zone-table-number";

const POS118 = "98845064-c288-42ad-bf7c-80185e40c90b";
const TAKEAWAY = "7532eed4-a6fd-4820-8cdd-8e54d034b021";
const FRONT = "a33f7ef8-0b5a-4b31-bc19-4fa54e0566e9";

describe("Hua floor table display", () => {
  it("preserves the name-only presentation for Lat Phrao", () => {
    expect(getFloorTableLabel({ branch_id: "46b17f9d-af09-4a2c-ab0c-578277b92476", table_code: "18", table_name: "กลับบ้าน6" }, "th")).toEqual({ nameOnly: true, primary: "กลับบ้าน6", secondary: null });
  });
  it.each([
    ["1", TAKEAWAY, "กลับบ้าน", "1"],
    ["5", TAKEAWAY, "กลับบ้าน", "5"],
    ["Z7532eed4-6", TAKEAWAY, "กลับบ้าน", "6"],
    ["6", FRONT, "หน้าร้าน", "1"],
    ["11", FRONT, "หน้าร้าน", "6"],
    ["17", FRONT, "หน้าร้าน", "12"]
  ])("shows the same zone number as table management for %s", (table_code,zone_id,table_name,number) => {
    const table = { branch_id: POS118, table_code, zone_id, table_name };
    expect(pos118TableDisplayCode(table)).toBe(number);
    expect(getFloorTableLabel(table, "th")).toEqual({ nameOnly: true, primary: number + " " + table_name, secondary: null });
  });
  it("shows the configured number even if the name is blank", () => {
    expect(getFloorTableLabel({ branch_id: POS118, table_code: "19", zone_id: null, table_name: " " }, "th").primary).toBe("19");
  });
  it.each(["unrelated-branch", null, undefined])("preserves the existing display for %s", (branch_id) => {
    expect(getFloorTableLabel({ branch_id, table_code: "18", table_name: "กลับบ้าน6" }, "th")).toEqual({ nameOnly: false, primary: "18", secondary: "กลับบ้าน6" });
  });
});
