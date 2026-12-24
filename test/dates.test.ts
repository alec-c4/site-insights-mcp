import { describe, expect, it } from "vitest";
import { previousRange, resolveRange } from "../src/dates.js";

const now = new Date("2026-12-24T10:00:00Z");

describe("resolveRange", () => {
  it("defaults to 28 full days ending after the lag", () => {
    expect(resolveRange({}, { lagDays: 1, now })).toEqual({ startDate: "2026-11-26", endDate: "2026-12-23" });
    expect(resolveRange({ days: 7 }, { lagDays: 3, now })).toEqual({ startDate: "2026-12-15", endDate: "2026-12-21" });
  });

  it("uses explicit dates", () => {
    expect(resolveRange({ startDate: "2026-01-01", endDate: "2026-01-31" }, { lagDays: 1, now })).toEqual({ startDate: "2026-01-01", endDate: "2026-01-31" });
  });

  it("rejects bad input", () => {
    expect(() => resolveRange({ startDate: "2026-02-30" }, { lagDays: 1, now })).toThrow();
    expect(() => resolveRange({ startDate: "2026-02-01", endDate: "2026-01-01" }, { lagDays: 1, now })).toThrow(/after/);
  });
});

describe("previousRange", () => {
  it("returns the preceding period of equal length", () => {
    expect(previousRange({ startDate: "2026-12-15", endDate: "2026-12-21" })).toEqual({ startDate: "2026-12-08", endDate: "2026-12-14" });
    expect(previousRange({ startDate: "2026-03-01", endDate: "2026-03-01" })).toEqual({ startDate: "2026-02-28", endDate: "2026-02-28" });
  });
});
