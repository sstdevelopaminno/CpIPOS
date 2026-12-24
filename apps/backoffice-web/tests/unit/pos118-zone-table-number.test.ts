import { describe, expect, it } from "vitest";
import { isPos118TableBranch, nextPos118ZoneTableNumber, nextPos118UnzonedTableNumber, pos118TableDisplayCode, pos118ZoneTableCode } from "../../src/lib/pos/pos118-zone-table-number";
import { POS118_CHOICE_SCOPE } from "../../src/lib/pos/pos118-existing-choice";
const takeaway = "7532eed4-a6fd-4820-8cdd-8e54d034b021";
const dining = "a33f7ef8-0b5a-4b31-bc19-4fa54e0566e9";
const other = "2f10d138-d5b1-416b-a9c5-f14f941698b0";
const newZone = "11111111-1111-4111-8111-111111111111";
describe("POS118 zone table numbering", () => {
  it("is scoped and retains legacy identifiers without rewriting them", () => {
    expect(isPos118TableBranch(POS118_CHOICE_SCOPE.branch_id)).toBe(true);
    expect(isPos118TableBranch("other")).toBe(false);
    expect(pos118TableDisplayCode({zone_id:takeaway,table_code:"5"})).toBe("5");
    expect(pos118TableDisplayCode({zone_id:dining,table_code:"6"})).toBe("1");
    expect(pos118TableDisplayCode({zone_id:dining,table_code:"17"})).toBe("12");
    expect(pos118TableDisplayCode({zone_id:other,table_code:"18"})).toBe("1");
    expect(pos118TableDisplayCode({zone_id:null,table_code:"18"})).toBe("18");
  });
  it("starts each new zone at one while existing zones continue independently", () => {
    const rows = [{zone_id:takeaway,table_code:"5"},{zone_id:dining,table_code:"17"},{zone_id:other,table_code:"18"}];
    expect(nextPos118ZoneTableNumber(rows,newZone)).toBe(1);
    expect(nextPos118ZoneTableNumber(rows,takeaway)).toBe(6);
    expect(nextPos118ZoneTableNumber(rows,dining)).toBe(13);
    expect(nextPos118ZoneTableNumber(rows,other)).toBe(2);
    expect(pos118ZoneTableCode(dining,1)).not.toBe(pos118ZoneTableCode(newZone,1));
    const fresh = {zone_id:newZone,table_code:pos118ZoneTableCode(newZone,1)};
    expect(pos118TableDisplayCode(fresh)).toBe("1");
    expect(nextPos118ZoneTableNumber([...rows,fresh],newZone)).toBe(2);
    expect(nextPos118UnzonedTableNumber([...rows,{zone_id:newZone,table_code:pos118ZoneTableCode(newZone,100)}])).toBe(19);
  });
  it("does not renumber existing legacy labels after deletion or search filtering", () => {
    expect(pos118TableDisplayCode({zone_id:dining,table_code:"17"})).toBe("12");
    expect(nextPos118ZoneTableNumber([],dining)).toBe(13);
  });
});
