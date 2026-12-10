import { clientOrderId } from "./clientOrderId.js";
import { floorToString, parseDecimal } from "./decimal.js";
import type { StrategyParams } from "./params.js";
import type { Plan, PlannedOrder, PositionSnapshot, SkippedSymbol, Target } from "./types.js";

/** Alpaca accepts notional with 2 decimals and fractional qty with up to 9. */
const NOTIONAL_DECIMALS = 2;
const QTY_DECIMALS = 9;

export interface PlanInput {
  readonly tradingDate: string;
  readonly equity: number;
  readonly positions: readonly PositionSnapshot[];
  readonly targets: readonly Target[];
  readonly params: Pick<StrategyParams, "rebalanceThreshold" | "minOrderNotional" | "strategyId">;
}

/**
 * Turn targets and current positions into the orders needed to reach them.
 *
 * - Off symbols that are still held are sold in full, whatever the size: the rule
 *   is "hold only while on", and an exit uses the exact position quantity.
 * - Otherwise a difference below `rebalanceThreshold * equity` is skipped (no churn).
 * - Increases are notional (dollar) market orders; reductions are fractional qty orders.
 * - Symbols with no usable signal (target null) are never traded.
 */
export function planRebalance(input: PlanInput): Plan {
  const { tradingDate, equity, positions, targets, params } = input;
  if (!(equity > 0)) throw new RangeError(`Equity must be positive, got ${equity}`);

  const bySymbol = new Map<string, PositionSnapshot>();
  for (const p of positions) {
    if (p.side !== "long") {
      throw new Error(`Unexpected ${p.side} position in ${p.symbol}; this strategy only holds long positions`);
    }
    bySymbol.set(p.symbol, p);
  }

  const managed = new Set(targets.map((t) => t.symbol));
  const unmanagedPositions = positions.filter((p) => !managed.has(p.symbol)).map((p) => p.symbol).sort();
  const thresholdValue = params.rebalanceThreshold * equity;

  const orders: PlannedOrder[] = [];
  const skipped: SkippedSymbol[] = [];

  for (const target of targets) {
    const { symbol, targetValue } = target;
    const position = bySymbol.get(symbol);
    const currentValue = position?.marketValue ?? 0;
    const heldQty = position ? parseDecimal(position.qty, `${symbol}.qty`) : 0;

    if (targetValue === null) {
      skipped.push({ symbol, reason: "no_signal", currentValue, targetValue: null, delta: null });
      continue;
    }

    const delta = targetValue - currentValue;
    const id = (side: "buy" | "sell") => clientOrderId(params.strategyId, tradingDate, symbol, side);

    if (targetValue === 0) {
      if (position === undefined || heldQty === 0) {
        skipped.push({ symbol, reason: "flat_and_off", currentValue, targetValue, delta: 0 });
      } else {
        orders.push({
          symbol,
          side: "sell",
          qty: position.qty,
          clientOrderId: id("sell"),
          reason: "exit",
          currentValue,
          targetValue,
          estimatedValue: currentValue,
        });
      }
      continue;
    }

    if (Math.abs(delta) < thresholdValue) {
      skipped.push({ symbol, reason: "below_threshold", currentValue, targetValue, delta });
      continue;
    }

    if (delta > 0) {
      const notional = floorToString(delta, NOTIONAL_DECIMALS);
      if (Number(notional) < params.minOrderNotional) {
        skipped.push({ symbol, reason: "below_min_notional", currentValue, targetValue, delta });
        continue;
      }
      orders.push({
        symbol,
        side: "buy",
        notional,
        clientOrderId: id("buy"),
        reason: "increase",
        currentValue,
        targetValue,
        estimatedValue: Number(notional),
      });
      continue;
    }

    // delta < 0 and target > 0: partial reduction. A position must exist here,
    // because currentValue > targetValue > 0.
    if (position === undefined) throw new Error(`Invariant: reduction without a position in ${symbol}`);
    if (!(position.currentPrice > 0)) throw new RangeError(`Invalid current price for ${symbol}: ${position.currentPrice}`);
    const rawQty = Math.min(-delta / position.currentPrice, heldQty);
    const qty = rawQty >= heldQty ? position.qty : floorToString(rawQty, QTY_DECIMALS);
    const estimatedValue = Number(qty) * position.currentPrice;
    if (estimatedValue < params.minOrderNotional) {
      skipped.push({ symbol, reason: "below_min_notional", currentValue, targetValue, delta });
      continue;
    }
    orders.push({
      symbol,
      side: "sell",
      qty,
      clientOrderId: id("sell"),
      reason: "reduce",
      currentValue,
      targetValue,
      estimatedValue,
    });
  }

  const sells = orders.filter((o) => o.side === "sell");
  const buys = orders.filter((o) => o.side === "buy");
  return {
    tradingDate,
    equity,
    thresholdValue,
    orders: [...sells, ...buys],
    skipped,
    unmanagedPositions,
  };
}

/**
 * Pre-trade funding check: the buys must fit in current buying power plus the
 * proceeds of the planned sells. Returns a reason string when they do not.
 */
export function fundingShortfall(plan: Plan, buyingPower: number): string | null {
  const buys = plan.orders.filter((o) => o.side === "buy").reduce((s, o) => s + o.estimatedValue, 0);
  const sells = plan.orders.filter((o) => o.side === "sell").reduce((s, o) => s + o.estimatedValue, 0);
  if (buys <= buyingPower + sells) return null;
  return `Planned buys $${buys.toFixed(2)} exceed buying power $${buyingPower.toFixed(2)} plus planned sells $${sells.toFixed(2)}`;
}
