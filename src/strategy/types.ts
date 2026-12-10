/** One completed daily bar. `date` is the trading session date in New York (YYYY-MM-DD). */
export interface DailyBar {
  readonly date: string;
  readonly close: number;
}

export type SignalState = "on" | "off" | "insufficient_history";

export interface Signal {
  readonly symbol: string;
  readonly state: SignalState;
  readonly smaShort: number | null;
  readonly smaLong: number | null;
  readonly barsAvailable: number;
  readonly lastBarDate: string | null;
}

/**
 * Target for one symbol. `targetValue` is null when there is no usable signal:
 * the planner then leaves that symbol untouched rather than guessing.
 */
export interface Target {
  readonly symbol: string;
  readonly weight: number | null;
  readonly targetValue: number | null;
}

export interface PositionSnapshot {
  readonly symbol: string;
  /** Exact quantity as returned by the API (decimal string). */
  readonly qty: string;
  readonly marketValue: number;
  readonly currentPrice: number;
  readonly side: "long" | "short";
}

export type OrderSide = "buy" | "sell";

export interface PlannedOrder {
  readonly symbol: string;
  readonly side: OrderSide;
  /** Exactly one of qty / notional is set. Both are decimal strings, as sent on the wire. */
  readonly qty?: string;
  readonly notional?: string;
  readonly clientOrderId: string;
  readonly reason: "increase" | "reduce" | "exit";
  readonly currentValue: number;
  readonly targetValue: number;
  /** Approximate dollar value of the order (notional, or qty * current price). */
  readonly estimatedValue: number;
}

export type SkipReason =
  | "below_threshold"
  | "below_min_notional"
  | "no_signal"
  | "flat_and_off";

export interface SkippedSymbol {
  readonly symbol: string;
  readonly reason: SkipReason;
  readonly currentValue: number;
  readonly targetValue: number | null;
  readonly delta: number | null;
}

export interface Plan {
  readonly tradingDate: string;
  readonly equity: number;
  readonly thresholdValue: number;
  /** Sells first, then buys, so sale proceeds can fund purchases. */
  readonly orders: readonly PlannedOrder[];
  readonly skipped: readonly SkippedSymbol[];
  /** Positions held in symbols outside the universe. Never touched; reported only. */
  readonly unmanagedPositions: readonly string[];
}
