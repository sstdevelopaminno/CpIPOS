import { describe, expect, it } from "vitest";
import { getFloorTableLabel } from "../../src/components/tables/floor-table-label";

describe("Hua floor table display", () => {
  it.each(["46b17f9d-af09-4a2c-ab0c-578277b92476", "98845064-c288-42ad-bf7c-80185e40c90b"])("shows only the name in Hua branch %s", (branch_id) => {
    expect(getFloorTableLabel({ branch_id, table_code: "18", table_name: "กลับบ้าน6" }, "th")).toEqual({ nameOnly: true, primary: "กลับบ้าน6", secondary: null });
  });
  it("does not reveal a table code when the Hua name is absent", () => {
    expect(getFloorTableLabel({ branch_id: "98845064-c288-42ad-bf7c-80185e40c90b", table_code: "18", table_name: " " }, "th").primary).toBe("โต๊ะไม่มีชื่อ");
  });
  it.each(["unrelated-branch", null, undefined])("preserves the existing display for %s", (branch_id) => {
    expect(getFloorTableLabel({ branch_id, table_code: "18", table_name: "กลับบ้าน6" }, "th")).toEqual({ nameOnly: false, primary: "18", secondary: "กลับบ้าน6" });
  });
});
