import { sma } from "./sma.js";
import type { DailyBar, Signal } from "./types.js";

/**
 * Trend signal for one symbol: "on" while SMA(short) > SMA(long), otherwise "off".
 * With fewer than `longWindow` bars the signal is "insufficient_history".
 * Bars may arrive in any order; they are sorted by date first.
 */
export function computeSignal(
  symbol: string,
  bars: readonly DailyBar[],
  shortWindow: number,
  longWindow: number,
): Signal {
  if (shortWindow >= longWindow) {
    throw new RangeError(`shortWindow (${shortWindow}) must be below longWindow (${longWindow})`);
  }
  const sorted = [...bars].sort((a, b) => a.date.localeCompare(b.date));
  for (const bar of sorted) {
    if (!Number.isFinite(bar.close) || bar.close <= 0) {
      throw new RangeError(`Invalid close ${bar.close} for ${symbol} on ${bar.date}`);
    }
  }
  const closes = sorted.map((b) => b.close);
  const smaShort = sma(closes, shortWindow);
  const smaLong = sma(closes, longWindow);
  const lastBarDate = sorted.at(-1)?.date ?? null;

  if (smaShort === null || smaLong === null) {
    return { symbol, state: "insufficient_history", smaShort, smaLong, barsAvailable: closes.length, lastBarDate };
  }
  return {
    symbol,
    state: smaShort > smaLong ? "on" : "off",
    smaShort,
    smaLong,
    barsAvailable: closes.length,
    lastBarDate,
  };
}
