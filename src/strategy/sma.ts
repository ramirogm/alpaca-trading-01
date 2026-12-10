/**
 * Simple moving average of the last `window` values.
 * Returns null when there are fewer than `window` values.
 */
export function sma(values: readonly number[], window: number): number | null {
  if (!Number.isInteger(window) || window <= 0) {
    throw new RangeError(`SMA window must be a positive integer, got ${window}`);
  }
  if (values.length < window) return null;
  let sum = 0;
  for (let i = values.length - window; i < values.length; i++) {
    sum += values[i] as number;
  }
  return sum / window;
}
