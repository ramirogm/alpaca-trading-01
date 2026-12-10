import { describe, expect, it } from "vitest";
import { CLIENT_ORDER_ID_MAX_LENGTH, clientOrderId } from "../src/strategy/index.js";

describe("clientOrderId", () => {
  it("is deterministic per (strategy, date, symbol, side)", () => {
    expect(clientOrderId("sma20-50", "2026-12-10", "SPY", "buy")).toBe("sma20-50-2026-12-10-SPY-buy");
    expect(clientOrderId("sma20-50", "2026-12-10", "SPY", "sell")).toBe("sma20-50-2026-12-10-SPY-sell");
    expect(clientOrderId("sma20-50", "2026-12-11", "SPY", "buy")).not.toBe(clientOrderId("sma20-50", "2026-12-10", "SPY", "buy"));
  });

  it("validates its inputs and the documented 128-character limit", () => {
    expect(() => clientOrderId("sma20-50", "12/10/2026", "SPY", "buy")).toThrow(RangeError);
    expect(() => clientOrderId("bad id", "2026-12-10", "SPY", "buy")).toThrow(RangeError);
    expect(() => clientOrderId("x".repeat(CLIENT_ORDER_ID_MAX_LENGTH), "2026-12-10", "SPY", "buy")).toThrow(/128/);
  });
});
