import type { OrderSide } from "./types.js";

/** Alpaca documents client_order_id as a string of at most 128 characters. */
export const CLIENT_ORDER_ID_MAX_LENGTH = 128;

const DATE_RE = /^\d{4}-\d{2}-\d{2}$/;
const TOKEN_RE = /^[A-Za-z0-9.-]+$/;

/**
 * Deterministic client order id for (strategy, trading date, symbol, side).
 * The same inputs always give the same id, so a rerun on the same day cannot
 * create a second order for the same symbol and side: Alpaca rejects a
 * duplicate client_order_id, and the executor looks the id up before submitting.
 */
export function clientOrderId(strategyId: string, tradingDate: string, symbol: string, side: OrderSide): string {
  if (!DATE_RE.test(tradingDate)) throw new RangeError(`tradingDate must be YYYY-MM-DD, got "${tradingDate}"`);
  if (!TOKEN_RE.test(strategyId)) throw new RangeError(`Invalid strategyId "${strategyId}"`);
  if (!TOKEN_RE.test(symbol)) throw new RangeError(`Invalid symbol "${symbol}"`);
  const id = `${strategyId}-${tradingDate}-${symbol}-${side}`;
  if (id.length > CLIENT_ORDER_ID_MAX_LENGTH) {
    throw new RangeError(`client order id exceeds ${CLIENT_ORDER_ID_MAX_LENGTH} chars: ${id}`);
  }
  return id;
}
