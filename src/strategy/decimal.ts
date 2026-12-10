/** Floor `value` to `decimals` places and format it as a decimal string. */
export function floorToString(value: number, decimals: number): string {
  if (!Number.isFinite(value) || value < 0) throw new RangeError(`Expected a finite non-negative number, got ${value}`);
  const factor = 10 ** decimals;
  // The small epsilon absorbs binary representation error (e.g. 0.29 * 100 = 28.999999999999996).
  const floored = Math.floor(value * factor + 1e-6) / factor;
  return floored.toFixed(decimals);
}

/** Parse a decimal string from the API, failing loudly on anything that is not a finite number. */
export function parseDecimal(value: string | null | undefined, field: string): number {
  if (value === null || value === undefined || value.trim() === "") {
    throw new TypeError(`Missing numeric field "${field}"`);
  }
  const n = Number(value);
  if (!Number.isFinite(n)) throw new TypeError(`Field "${field}" is not a number: "${value}"`);
  return n;
}
