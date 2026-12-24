import { describe, expect, it } from "vitest";
import { getFloorTableLabel } from "../../src/components/tables/floor-table-label";

describe("Hua floor table display", () => {
  it.each(["46b17f9d-af09-4a2c-ab0c-578277b92476"])("shows only the name in Hua branch %s", (branch_id) => {
    expect(getFloorTableLabel({ branch_id, zone_id: null, table_code: "18", table_name: "กลับบ้าน6" }, "th")).toEqual({ nameOnly: true, primary: "กลับบ้าน6", secondary: null });
  });
  it("POS-118 uses the number from table management, not the name", () => {
    const branch_id = "98845064-c288-42ad-bf7c-80185e40c90b";
    const zone_id = "a33f7ef8-0b5a-4b31-bc19-4fa54e0566e9";
    expect(getFloorTableLabel({branch_id,zone_id,table_code:"6",table_name:"หน้าร้าน"}, "th").primary).toBe("1 · หน้าร้าน");
    expect(getFloorTableLabel({branch_id,zone_id,table_code:"Za33f7ef8-13",table_name:" "}, "th").primary).toBe("13");
    expect(getFloorTableLabel({branch_id,zone_id:null,table_code:"18",table_name:" "}, "th").primary).toBe("18");
  });
  it.each(["unrelated-branch", null, undefined])("preserves the existing display for %s", (branch_id) => {
    expect(getFloorTableLabel({ branch_id, zone_id: null, table_code: "18", table_name: "กลับบ้าน6" }, "th")).toEqual({ nameOnly: false, primary: "18", secondary: "กลับบ้าน6" });
  });
});
