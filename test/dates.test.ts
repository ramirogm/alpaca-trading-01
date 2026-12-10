import { describe, expect, it } from "vitest";
import { completedBars, floorToString, parseDecimal, subtractDays, toNewYorkDate } from "../src/strategy/index.js";

describe("dates", () => {
  it("dates an instant in New York time, across DST", () => {
    // 03:00 UTC on Dec 11 is still Dec 10 in New York (EST, UTC-5).
    expect(toNewYorkDate(new Date("2026-12-11T03:00:00Z"))).toBe("2026-12-10");
    // Alpaca daily bars are stamped at midnight ET: 04:00Z in summer, 05:00Z in winter.
    expect(toNewYorkDate(new Date("2026-07-01T04:00:00Z"))).toBe("2026-07-01");
    expect(toNewYorkDate(new Date("2026-12-01T05:00:00Z"))).toBe("2026-12-01");
  });

  it("subtracts calendar days", () => {
    expect(subtractDays("2026-03-01", 1)).toBe("2026-02-28");
    expect(subtractDays("2026-12-10", 120)).toBe("2026-08-12");
  });

  it("keeps only sessions completed before the trading date", () => {
    const bars = [
      { date: "2026-12-08", close: 1 },
      { date: "2026-12-09", close: 2 },
      { date: "2026-12-10", close: 3 },
    ];
    expect(completedBars(bars, "2026-12-10").map((b) => b.date)).toEqual(["2026-12-08", "2026-12-09"]);
  });
});

describe("decimals", () => {
  it("floors instead of rounding", () => {
    expect(floorToString(10.999, 2)).toBe("10.99");
    expect(floorToString(0.29, 2)).toBe("0.29");
    expect(floorToString(1 / 3, 9)).toBe("0.333333333");
  });

  it("parses API decimal strings and fails loudly on garbage", () => {
    expect(parseDecimal("100000.25", "equity")).toBe(100_000.25);
    expect(() => parseDecimal(undefined, "equity")).toThrow(/Missing/);
    expect(() => parseDecimal("abc", "equity")).toThrow(/not a number/);
  });
});
