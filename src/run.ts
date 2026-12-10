import { describeError } from "./broker/alpaca.js";
import type { AccountSnapshot, Broker } from "./broker/types.js";
import { ExecutionError, executePlan, type OrderResult } from "./execute.js";
import type { RunLogger } from "./log.js";
import {
  completedBars,
  computeSignal,
  computeTargets,
  fundingShortfall,
  planRebalance,
  subtractDays,
  toNewYorkDate,
  type Plan,
  type Signal,
  type StrategyParams,
  type Target,
} from "./strategy/index.js";

export interface RunOptions {
  readonly dryRun: boolean;
  /** Only allowed together with dryRun: preview a plan while the market is closed. */
  readonly ignoreMarketHours: boolean;
  readonly fillTimeoutMs: number;
  readonly pollIntervalMs: number;
  readonly sleep?: (ms: number) => Promise<void>;
}

export type RunStatus = "skipped_market_closed" | "no_orders" | "dry_run" | "executed" | "failed";

export interface RunResult {
  readonly status: RunStatus;
  readonly tradingDate: string | null;
  readonly signals?: readonly Signal[];
  readonly targets?: readonly Target[];
  readonly plan?: Plan;
  readonly results?: readonly OrderResult[];
  readonly error?: Record<string, unknown>;
}

/**
 * One daily run: clock -> account -> assets -> bars -> signal -> target -> reconcile -> execute.
 * Every input and decision is logged. Throws only for programming errors; operational
 * failures come back as status "failed" with the error logged.
 */
export async function runOnce(broker: Broker, params: StrategyParams, logger: RunLogger, options: RunOptions): Promise<RunResult> {
  if (options.ignoreMarketHours && !options.dryRun) {
    throw new Error("--ignore-market-hours is only allowed with --dry-run");
  }
  logger.log("run.start", { dryRun: options.dryRun, ignoreMarketHours: options.ignoreMarketHours, params });

  let tradingDate: string | null = null;
  try {
    // 1. Market clock: skip when closed.
    const clock = await broker.getClock();
    tradingDate = toNewYorkDate(clock.timestamp);
    logger.log("input.clock", { tradingDate, ...clock });
    if (!clock.isOpen && !options.ignoreMarketHours) {
      logger.log("run.skipped", { reason: "market_closed", nextOpen: clock.nextOpen });
      return { status: "skipped_market_closed", tradingDate };
    }

    // 2. Account.
    const account = await broker.getAccount();
    logger.log("input.account", { ...account });
    assertAccountUsable(account);

    // 3. Assets must be tradable and fractionable (orders use fractional qty / notional).
    for (const symbol of params.symbols) {
      const asset = await broker.getAsset(symbol);
      if (!asset.tradable || !asset.fractionable || asset.status !== "active") {
        throw new Error(`Asset ${symbol} is not usable: ${JSON.stringify(asset)}`);
      }
    }

    // 4. Daily bars, completed sessions only.
    const start = subtractDays(tradingDate, params.historyCalendarDays);
    const rawBars = await broker.getDailyBars(params.symbols, start, clock.timestamp);

    // 5. Signals.
    const signals = params.symbols.map((symbol) => {
      const bars = completedBars(rawBars[symbol] ?? [], tradingDate as string);
      logger.log("input.bars", { symbol, count: bars.length, first: bars[0]?.date ?? null, last: bars.at(-1)?.date ?? null, closes: bars.map((b) => b.close) });
      return computeSignal(symbol, bars, params.shortWindow, params.longWindow);
    });
    for (const s of signals) {
      logger.log("decision.signal", { ...s });
      if (s.state === "insufficient_history") logger.log("warning", { message: `Not enough history for ${s.symbol}; leaving it untouched` });
    }

    // 6. Targets.
    const targets = computeTargets(signals, account.equity, params.maxWeight);
    logger.log("decision.targets", { equity: account.equity, targets });

    // 7. Positions and reconciliation.
    const positions = await broker.getPositions();
    logger.log("input.positions", { positions });
    const plan = planRebalance({ tradingDate, equity: account.equity, positions, targets, params });
    logger.log("decision.plan", { ...plan });
    if (plan.unmanagedPositions.length > 0) {
      logger.log("warning", { message: `Positions outside the universe are ignored: ${plan.unmanagedPositions.join(", ")}` });
    }

    const shortfall = fundingShortfall(plan, account.buyingPower);
    if (shortfall) throw new Error(shortfall);

    if (plan.orders.length === 0) {
      logger.log("run.end", { status: "no_orders" });
      return { status: "no_orders", tradingDate, signals, targets, plan, results: [] };
    }

    // 8. Execute.
    const results = await executePlan(broker, plan.orders, logger, {
      dryRun: options.dryRun,
      fillTimeoutMs: options.fillTimeoutMs,
      pollIntervalMs: options.pollIntervalMs,
      sleep: options.sleep,
    });
    const status: RunStatus = options.dryRun ? "dry_run" : "executed";
    logger.log("run.end", {
      status,
      orders: results.map((r) => ({ clientOrderId: r.planned.clientOrderId, outcome: r.outcome, status: r.order?.status ?? null })),
    });
    return { status, tradingDate, signals, targets, plan, results };
  } catch (err) {
    const error = describeError(err);
    const results = err instanceof ExecutionError ? err.results : undefined;
    logger.log("run.failed", { error, results });
    return { status: "failed", tradingDate, error, results };
  }
}

function assertAccountUsable(a: AccountSnapshot): void {
  if (a.status !== "ACTIVE") throw new Error(`Account status is ${a.status}, expected ACTIVE`);
  if (a.tradingBlocked || a.accountBlocked) throw new Error("Account is blocked from trading");
  if (a.currency !== "USD") throw new Error(`Unexpected account currency ${a.currency}`);
  if (!(a.equity > 0)) throw new Error(`Account equity must be positive, got ${a.equity}`);
}
