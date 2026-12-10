import type { DailyBar } from "./types.js";

const NY_DATE = new Intl.DateTimeFormat("en-CA", {
  timeZone: "America/New_York",
  year: "numeric",
  month: "2-digit",
  day: "2-digit",
});

/** Calendar date in New York (YYYY-MM-DD) for an instant. US equity sessions are dated in ET. */
export function toNewYorkDate(instant: Date): string {
  if (Number.isNaN(instant.getTime())) throw new RangeError("Invalid date");
  return NY_DATE.format(instant);
}

/** YYYY-MM-DD minus `days` calendar days. */
export function subtractDays(isoDate: string, days: number): string {
  const d = new Date(`${isoDate}T12:00:00Z`);
  d.setUTCDate(d.getUTCDate() - days);
  return d.toISOString().slice(0, 10);
}

/**
 * Keep only bars from sessions strictly before `tradingDate`. While the market
 * is open, today's daily bar is still forming; the signal uses completed
 * sessions only, so a run at 10:00 and a rerun at 15:00 see the same inputs.
 */
export function completedBars(bars: readonly DailyBar[], tradingDate: string): DailyBar[] {
  return bars.filter((b) => b.date < tradingDate);
}
