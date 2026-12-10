import { describe, expect, it } from "vitest";
import { computeTargets, type Signal, type SignalState } from "../src/strategy/index.js";

const sig = (symbol: string, state: SignalState): Signal => ({
  symbol,
  state,
  smaShort: null,
  smaLong: null,
  barsAvailable: 0,
  lastBarDate: null,
});

describe("computeTargets", () => {
  it("caps each on symbol at maxWeight; the rest stays in cash", () => {
    const targets = computeTargets([sig("SPY", "on"), sig("QQQ", "on"), sig("TLT", "off")], 100_000, 0.2);
    expect(targets).toEqual([
      { symbol: "SPY", weight: 0.2, targetValue: 20_000 },
      { symbol: "QQQ", weight: 0.2, targetValue: 20_000 },
      { symbol: "TLT", weight: 0, targetValue: 0 },
    ]);
  });

  it("uses equal weight when it is below the cap", () => {
    const targets = computeTargets([sig("A", "on"), sig("B", "on"), sig("C", "on"), sig("D", "on")], 1_000, 0.5);
    for (const t of targets) expect(t.weight).toBe(0.25);
    expect(targets.reduce((s, t) => s + (t.targetValue ?? 0), 0)).toBeCloseTo(1_000);
  });

  it("puts everything in cash when nothing is on", () => {
    const targets = computeTargets([sig("SPY", "off"), sig("QQQ", "off")], 50_000, 0.2);
    expect(targets.every((t) => t.targetValue === 0)).toBe(true);
  });

  it("gives a null target (leave as is) when history is insufficient", () => {
    const [spy, iwm] = computeTargets([sig("SPY", "on"), sig("IWM", "insufficient_history")], 10_000, 0.2);
    expect(spy).toEqual({ symbol: "SPY", weight: 0.2, targetValue: 2_000 });
    expect(iwm).toEqual({ symbol: "IWM", weight: null, targetValue: null });
  });

  it("rejects non-positive equity and an invalid cap", () => {
    expect(() => computeTargets([], 0, 0.2)).toThrow(RangeError);
    expect(() => computeTargets([], 100, 0)).toThrow(RangeError);
    expect(() => computeTargets([], 100, 1.5)).toThrow(RangeError);
  });
});
