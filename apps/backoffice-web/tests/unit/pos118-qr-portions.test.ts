import { describe, expect, it } from "vitest";
import { POS118_CHOICE_INGREDIENTS as ids } from "@/lib/pos/pos118-existing-choice";
import { quotePos118Portions, changePos118Portions, pos118PortionLineKey, parsePos118PortionLineKey } from "@/lib/pos/pos118-qr-portions";
const rates = {[ids[0]]: {"1":10,"2":18},[ids[1]]: {"1":12,"2":23}};
const a = {ingredient_id:ids[0],quantity:1};
const b = {ingredient_id:ids[1],quantity:1};
describe("POS118 per-bowl portions", () => {
  it("includes one portion and prices configured extra quantities, not bowl count", () => {
    expect(quotePos118Portions(rates,[a])).toBe(0);
    expect(quotePos118Portions(rates,[{...a,quantity:3},b])).toBe(30);
    expect(quotePos118Portions(rates,[b,a])).toBe(10);
  });
  it("requires configured rates and real ingredient IDs", () => {
    expect(quotePos118Portions(rates,[{...a,quantity:4}])).toBeNull();
    expect(quotePos118Portions(rates,[a,a])).toBeNull();
    expect(quotePos118Portions(rates,[{...a,quantity:1.5}])).toBeNull();
    expect(quotePos118Portions(rates,[{ingredient_id:"foreign",quantity:1}])).toBeNull();
  });
  it("steps quantities, preserves included portion order, and separates variants", () => {
    const one=changePos118Portions(rates,[],ids[0],1);
    const two=changePos118Portions(rates,one,ids[0],1);
    expect(two).toEqual([{...a,quantity:2}]);
    expect(pos118PortionLineKey("product",one)).not.toBe(pos118PortionLineKey("product",two));
    expect(parsePos118PortionLineKey(pos118PortionLineKey("product",two))).toEqual(two);
    expect(changePos118Portions(rates,[a],ids[0],-1)).toEqual([]);
    expect(changePos118Portions(rates,[{...a,quantity:3}],ids[0],1)).toEqual([{...a,quantity:3}]);
  });
});
