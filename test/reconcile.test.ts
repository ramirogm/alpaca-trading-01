import { describe, expect, it } from "vitest";
import {
  DEFAULT_PARAMS,
  fundingShortfall,
  planRebalance,
  type PositionSnapshot,
  type Target,
} from "../src/strategy/index.js";

const DATE = "2026-12-10";
const EQUITY = 100_000;

const pos = (symbol: string, qty: string, price: number): PositionSnapshot => ({
  symbol,
  qty,
  currentPrice: price,
  marketValue: Number(qty) * price,
  side: "long",
});
const target = (symbol: string, targetValue: number | null): Target => ({
  symbol,
  weight: targetValue === null ? null : targetValue / EQUITY,
  targetValue,
});
const plan = (positions: PositionSnapshot[], targets: Target[], equity = EQUITY) =>
  planRebalance({ tradingDate: DATE, equity, positions, targets, params: DEFAULT_PARAMS });

describe("planRebalance", () => {
  it("buys the full target notional from cash", () => {
    const p = plan([], [target("SPY", 20_000)]);
    expect(p.orders).toEqual([
      {
        symbol: "SPY",
        side: "buy",
        notional: "20000.00",
        clientOrderId: "sma20-50-2026-12-10-SPY-buy",
        reason: "increase",
        currentValue: 0,
        targetValue: 20_000,
        estimatedValue: 20_000,
      },
    ]);
    expect(p.thresholdValue).toBe(1_000);
  });

  it("skips differences below the rebalance threshold (1% of equity)", () => {
    // Holding $19,100 against a $20,000 target: $900 < $1,000 threshold.
    const p = plan([pos("SPY", "38.2", 500)], [target("SPY", 20_000)]);
    expect(p.orders).toEqual([]);
    expect(p.skipped).toEqual([
      { symbol: "SPY", reason: "below_threshold", currentValue: 19_100, targetValue: 20_000, delta: 900 },
    ]);
  });

  it("trades once the difference reaches the threshold", () => {
    // $18,900 held against $20,000: $1,100 >= $1,000.
    const p = plan([pos("SPY", "37.8", 500)], [target("SPY", 20_000)]);
    expect(p.orders).toHaveLength(1);
    expect(p.orders[0]).toMatchObject({ side: "buy", notional: "1100.00", reason: "increase" });
  });

  it("floors buy notional to cents", () => {
    const p = plan([], [target("SPY", 12_345.6789)]);
    expect(p.orders[0]?.notional).toBe("12345.67");
  });

  it("reduces an overweight position with a fractional qty sell", () => {
    // $30,000 held, target $20,000: sell $10,000 / $300 = 33.333333333 shares.
    const p = plan([pos("QQQ", "100", 300)], [target("QQQ", 20_000)]);
    expect(p.orders).toEqual([
      expect.objectContaining({ side: "sell", qty: "33.333333333", reason: "reduce", clientOrderId: "sma20-50-2026-12-10-QQQ-sell" }),
    ]);
    expect(p.orders[0]?.notional).toBeUndefined();
  });

  it("exits an off symbol in full using the exact position qty, even below the threshold", () => {
    const p = plan([pos("TLT", "1.234567891", 90)], [target("TLT", 0)]);
    expect(p.orders).toEqual([
      expect.objectContaining({ side: "sell", qty: "1.234567891", reason: "exit", targetValue: 0 }),
    ]);
  });

  it("does nothing for an off symbol that is not held", () => {
    const p = plan([], [target("TLT", 0)]);
    expect(p.orders).toEqual([]);
    expect(p.skipped[0]?.reason).toBe("flat_and_off");
  });

  it("never trades a symbol without a usable signal", () => {
    const p = plan([pos("IWM", "10", 200)], [target("IWM", null)]);
    expect(p.orders).toEqual([]);
    expect(p.skipped).toEqual([{ symbol: "IWM", reason: "no_signal", currentValue: 2_000, targetValue: null, delta: null }]);
  });

  it("is a no-op day when every position is already at target", () => {
    const positions = [pos("SPY", "40", 500), pos("QQQ", "50", 400), pos("EFA", "250", 80)];
    const targets = [target("SPY", 20_000), target("QQQ", 20_000), target("EFA", 20_000), target("IWM", 0), target("TLT", 0)];
    const p = plan(positions, targets);
    expect(p.orders).toEqual([]);
    expect(p.skipped.map((s) => s.reason)).toEqual(["below_threshold", "below_threshold", "below_threshold", "flat_and_off", "flat_and_off"]);
  });

  it("orders sells before buys", () => {
    const p = plan([pos("TLT", "100", 90)], [target("SPY", 20_000), target("TLT", 0)]);
    expect(p.orders.map((o) => `${o.side}:${o.symbol}`)).toEqual(["sell:TLT", "buy:SPY"]);
  });

  it("skips orders below the minimum notional", () => {
    const p = planRebalance({
      tradingDate: DATE,
      equity: 50,
      positions: [],
      targets: [{ symbol: "SPY", weight: 0.01, targetValue: 0.5 }],
      params: DEFAULT_PARAMS,
    });
    expect(p.orders).toEqual([]);
    expect(p.skipped[0]?.reason).toBe("below_min_notional");
  });

  it("reports positions outside the universe and never trades them", () => {
    const p = plan([pos("AAPL", "1", 200)], [target("SPY", 20_000)]);
    expect(p.unmanagedPositions).toEqual(["AAPL"]);
    expect(p.orders.map((o) => o.symbol)).toEqual(["SPY"]);
  });

  it("fails loudly on a short position", () => {
    expect(() => plan([{ ...pos("SPY", "-5", 500), side: "short" }], [target("SPY", 0)])).toThrow(/short position/);
  });

  it("produces the same client order ids for the same day, so reruns cannot duplicate", () => {
    const a = plan([], [target("SPY", 20_000)]);
    const b = plan([], [target("SPY", 19_000)]);
    expect(a.orders[0]?.clientOrderId).toBe(b.orders[0]?.clientOrderId);
  });
});

describe("fundingShortfall", () => {
  it("accepts buys covered by buying power plus sell proceeds", () => {
    const p = plan([pos("TLT", "100", 90)], [target("SPY", 20_000), target("TLT", 0)]);
    expect(fundingShortfall(p, 11_000)).toBeNull();
  });

  it("reports buys that cannot be funded", () => {
    const p = plan([], [target("SPY", 20_000)]);
    expect(fundingShortfall(p, 5_000)).toMatch(/exceed buying power/);
  });
});
