import { describe, expect, it } from "vitest";
import {
  claimNewYearGreeting,
  isNewYearGreetingEligible,
  NEW_YEAR_START,
  NEW_YEAR_END,
  NEW_YEAR_SEEN_KEY,
  NEW_YEAR_AUTO_HIDE_MS,
} from "../../src/lib/pos/new-year-greeting";

function pref() {
  const values = new Map<string, string>();
  return {
    getItem: (key: string) => values.get(key) ?? null,
    setItem: (key: string, value: string) => { values.set(key, value); },
  };
}

describe("New Year 2027 POS greeting", () => {
  it("only allows the exact Jan 1 Bangkok calendar day", () => {
    expect(new Date(NEW_YEAR_START).toISOString()).toBe("2026-12-31T17:00:00.000Z");
    expect(new Date(NEW_YEAR_END).toISOString()).toBe("2027-01-01T17:00:00.000Z");
    expect(isNewYearGreetingEligible("/preview/pos", NEW_YEAR_START - 1)).toBe(false);
    expect(isNewYearGreetingEligible("/preview/pos", NEW_YEAR_START)).toBe(true);
    expect(isNewYearGreetingEligible("/preview/pos", NEW_YEAR_END - 1)).toBe(true);
    expect(isNewYearGreetingEligible("/preview/pos", NEW_YEAR_END)).toBe(false);
    expect(isNewYearGreetingEligible("/preview/pos", NaN)).toBe(false);
  });

  it("supports POS routes, not kitchen, customer display, login, IT, or unrelated paths", () => {
    expect(isNewYearGreetingEligible("/preview/pos/stock", NEW_YEAR_START)).toBe(true);
    for (const path of ["/preview/pos/kitchen", "/preview/pos/kitchen/jobs", "/preview/pos/customer-display", "/preview/pos/customer-display-v2/view", "/login/store", "/it", "/preview/pos-fake"]) {
      expect(isNewYearGreetingEligible(path, NEW_YEAR_START)).toBe(false);
    }
  });

  it("claims exactly once per storage profile, and does not share across separate profiles", () => {
    const first = pref();
    expect(claimNewYearGreeting(first)).toBe(true);
    expect(first.getItem(NEW_YEAR_SEEN_KEY)).toBe("1");
    expect(claimNewYearGreeting(first)).toBe(false);
    expect(claimNewYearGreeting(pref())).toBe(true);
  });

  it("fails open for storage read/write errors or ineffective persistence", () => {
    const fail = () => { throw new Error("not available"); };
    expect(claimNewYearGreeting({ getItem: fail, setItem: fail })).toBe(false);
    expect(claimNewYearGreeting({ getItem: () => null, setItem: fail })).toBe(false);
    expect(claimNewYearGreeting({ getItem: () => null, setItem: () => {} })).toBe(false);
    expect(NEW_YEAR_AUTO_HIDE_MS).toBe(3000);
  });
});
