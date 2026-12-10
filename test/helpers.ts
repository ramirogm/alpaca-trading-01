import type { DailyBar } from "../src/strategy/index.js";

/** `closes.length` consecutive daily bars ending the day before 2026-12-10. */
export function barsFromCloses(closes: readonly number[], lastDate = "2026-12-09"): DailyBar[] {
  const end = new Date(`${lastDate}T12:00:00Z`);
  return closes.map((close, i) => {
    const d = new Date(end);
    d.setUTCDate(end.getUTCDate() - (closes.length - 1 - i));
    return { date: d.toISOString().slice(0, 10), close };
  });
}

/** n closes rising linearly from `start` by `step`. */
export function ramp(n: number, start: number, step: number): number[] {
  return Array.from({ length: n }, (_, i) => start + i * step);
}
