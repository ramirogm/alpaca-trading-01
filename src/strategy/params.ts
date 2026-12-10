/**
 * Strategy parameters. Kept in code (not env) so a run is fully described by
 * the commit it was built from. Every run logs the parameters it used.
 */
export interface StrategyParams {
  /** Universe. Only these symbols are ever traded. */
  readonly symbols: readonly string[];
  /** Short simple-moving-average window, in daily bars. */
  readonly shortWindow: number;
  /** Long simple-moving-average window, in daily bars. */
  readonly longWindow: number;
  /** Maximum weight of any single symbol, as a fraction of account equity. */
  readonly maxWeight: number;
  /** Skip a trade when |target - current| is below this fraction of equity. */
  readonly rebalanceThreshold: number;
  /** Never send an order smaller than this many dollars. */
  readonly minOrderNotional: number;
  /** Prefix of every client order id; identifies this strategy's orders. */
  readonly strategyId: string;
  /** Calendar days of history to request; must comfortably cover longWindow trading days. */
  readonly historyCalendarDays: number;
}

export const DEFAULT_PARAMS: StrategyParams = Object.freeze({
  symbols: Object.freeze(["SPY", "QQQ", "IWM", "EFA", "TLT"]),
  shortWindow: 20,
  longWindow: 50,
  maxWeight: 0.2,
  rebalanceThreshold: 0.01,
  minOrderNotional: 1,
  strategyId: "sma20-50",
  historyCalendarDays: 120,
});
