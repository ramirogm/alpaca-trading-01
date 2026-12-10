import type { Signal, Target } from "./types.js";

/**
 * Equal weight across "on" symbols, each capped at `maxWeight`; the rest is cash.
 * "off" symbols target zero. Symbols without a usable signal get a null target,
 * which the planner treats as "leave as is".
 */
export function computeTargets(signals: readonly Signal[], equity: number, maxWeight: number): Target[] {
  if (!(equity > 0)) throw new RangeError(`Equity must be positive, got ${equity}`);
  if (!(maxWeight > 0 && maxWeight <= 1)) throw new RangeError(`maxWeight must be in (0, 1], got ${maxWeight}`);

  const onCount = signals.filter((s) => s.state === "on").length;
  const weightPerOn = onCount === 0 ? 0 : Math.min(1 / onCount, maxWeight);

  return signals.map((s) => {
    switch (s.state) {
      case "on":
        return { symbol: s.symbol, weight: weightPerOn, targetValue: weightPerOn * equity };
      case "off":
        return { symbol: s.symbol, weight: 0, targetValue: 0 };
      case "insufficient_history":
        return { symbol: s.symbol, weight: null, targetValue: null };
    }
  });
}
