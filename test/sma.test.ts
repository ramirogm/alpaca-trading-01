import { describe, expect, it } from "vitest";
import { sma } from "../src/strategy/index.js";

describe("sma", () => {
  it("averages the last `window` values", () => {
    expect(sma([1, 2, 3, 4, 5], 2)).toBe(4.5);
    expect(sma([1, 2, 3, 4, 5], 5)).toBe(3);
  });

  it("returns null when there are fewer values than the window", () => {
    expect(sma([1, 2, 3], 4)).toBeNull();
    expect(sma([], 1)).toBeNull();
  });

  it("rejects a non-positive or fractional window", () => {
    expect(() => sma([1, 2], 0)).toThrow(RangeError);
    expect(() => sma([1, 2], 1.5)).toThrow(RangeError);
  });
});
