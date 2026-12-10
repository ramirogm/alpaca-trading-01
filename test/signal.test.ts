import { describe, expect, it } from "vitest";
import { computeSignal } from "../src/strategy/index.js";
import { barsFromCloses, ramp } from "./helpers.js";

describe("computeSignal", () => {
  it("is on when SMA20 is above SMA50 (uptrend)", () => {
    const s = computeSignal("SPY", barsFromCloses(ramp(60, 100, 1)), 20, 50);
    expect(s.state).toBe("on");
    expect(s.smaShort).toBeGreaterThan(s.smaLong ?? Infinity);
    expect(s.barsAvailable).toBe(60);
    expect(s.lastBarDate).toBe("2026-12-09");
  });

  it("is off when SMA20 is below SMA50 (downtrend)", () => {
    const s = computeSignal("SPY", barsFromCloses(ramp(60, 200, -1)), 20, 50);
    expect(s.state).toBe("off");
  });

  it("is off when the averages are exactly equal (strictly greater is required)", () => {
    const s = computeSignal("SPY", barsFromCloses(Array<number>(50).fill(100)), 20, 50);
    expect(s.smaShort).toBe(100);
    expect(s.smaLong).toBe(100);
    expect(s.state).toBe("off");
  });

  it("flips from off to on when the recent closes cross above the long average", () => {
    const flat = Array<number>(50).fill(100);
    expect(computeSignal("QQQ", barsFromCloses(flat), 20, 50).state).toBe("off");
    const crossed = [...flat.slice(5), 110, 110, 110, 110, 110];
    expect(computeSignal("QQQ", barsFromCloses(crossed), 20, 50).state).toBe("on");
  });

  it("flips from on to off when the recent closes drop below the long average", () => {
    const flat = Array<number>(50).fill(100);
    const crossed = [...flat.slice(5), 90, 90, 90, 90, 90];
    expect(computeSignal("QQQ", barsFromCloses(crossed), 20, 50).state).toBe("off");
  });

  it("reports insufficient history below the long window, without guessing", () => {
    const s = computeSignal("IWM", barsFromCloses(ramp(49, 100, 1)), 20, 50);
    expect(s.state).toBe("insufficient_history");
    expect(s.smaLong).toBeNull();
    expect(s.smaShort).not.toBeNull();
    expect(s.barsAvailable).toBe(49);
  });

  it("reports insufficient history with no bars at all", () => {
    const s = computeSignal("IWM", [], 20, 50);
    expect(s.state).toBe("insufficient_history");
    expect(s.lastBarDate).toBeNull();
  });

  it("sorts bars by date, so the input order does not matter", () => {
    const bars = barsFromCloses(ramp(60, 100, 1));
    const shuffled = [...bars].reverse();
    expect(computeSignal("SPY", shuffled, 20, 50)).toEqual(computeSignal("SPY", bars, 20, 50));
  });

  it("uses only the most recent bars", () => {
    const old = Array<number>(100).fill(1_000);
    const recent = ramp(60, 100, 1);
    const withOld = computeSignal("SPY", barsFromCloses([...old, ...recent]), 20, 50);
    const withoutOld = computeSignal("SPY", barsFromCloses(recent), 20, 50);
    expect(withOld.smaShort).toBe(withoutOld.smaShort);
    expect(withOld.smaLong).toBe(withoutOld.smaLong);
  });

  it("rejects invalid closes and window order", () => {
    expect(() => computeSignal("SPY", barsFromCloses([...ramp(59, 100, 1), 0]), 20, 50)).toThrow(RangeError);
    expect(() => computeSignal("SPY", [], 50, 20)).toThrow(RangeError);
  });
});
