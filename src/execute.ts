import { describeError } from "./broker/alpaca.js";
import { TERMINAL_ORDER_STATUSES, type Broker, type OrderSnapshot } from "./broker/types.js";
import type { RunLogger } from "./log.js";
import type { PlannedOrder } from "./strategy/index.js";

export type OrderOutcome =
  /** Dry run: nothing sent. */
  | "dry_run"
  /** Sent by this run. */
  | "submitted"
  /** An order with this client order id already existed (earlier run, or an ambiguous retry). */
  | "already_exists"
  /** Submit failed and the follow-up lookup failed too: state unknown. */
  | "unknown";

export interface OrderResult {
  readonly planned: PlannedOrder;
  readonly outcome: OrderOutcome;
  /** Latest known state of the order, if one exists. */
  readonly order: OrderSnapshot | null;
}

export interface ExecuteOptions {
  readonly dryRun: boolean;
  /** How long to wait for orders to reach a final state. */
  readonly fillTimeoutMs: number;
  readonly pollIntervalMs: number;
  readonly sleep?: (ms: number) => Promise<void>;
  readonly now?: () => number;
}

/** Thrown when execution cannot continue safely. Carries what was already done. */
export class ExecutionError extends Error {
  override name = "ExecutionError";
  constructor(
    message: string,
    readonly results: readonly OrderResult[],
  ) {
    super(message);
  }
}

const defaultSleep = (ms: number) => new Promise<void>((resolve) => setTimeout(resolve, ms));

/**
 * Place the planned orders idempotently.
 *
 * For each order:
 *  1. Look up its deterministic client order id. If an order exists, do not submit again.
 *  2. Otherwise submit it (unless dry run).
 *  3. If the submit fails for any reason, look the id up again: if the order exists, the
 *     earlier attempt succeeded (or a concurrent run won); if not, stop and fail loudly.
 *
 * Sells go first. Buys are only sent once every sell has filled, so a failed sell can
 * never leave the account with buys it could not fund. Any non-filled final state, or a
 * sell still open at the timeout, raises ExecutionError. Rerunning is always safe.
 */
export async function executePlan(
  broker: Broker,
  orders: readonly PlannedOrder[],
  logger: RunLogger,
  options: ExecuteOptions,
): Promise<OrderResult[]> {
  const results: OrderResult[] = [];
  const sells = orders.filter((o) => o.side === "sell");
  const buys = orders.filter((o) => o.side === "buy");

  for (const order of sells) results.push(await placeOne(broker, order, logger, options, results));
  if (!options.dryRun && sells.length > 0) {
    await awaitFinal(broker, results, logger, options, "sell");
    const unfilled = results.filter((r) => r.planned.side === "sell" && r.order?.status !== "filled");
    if (unfilled.length > 0) {
      const detail = unfilled.map((r) => `${r.planned.symbol}:${r.order?.status ?? "none"}`).join(", ");
      throw new ExecutionError(`Sells not filled (${detail}); buys were not placed. A rerun is safe.`, results);
    }
  }

  for (const order of buys) results.push(await placeOne(broker, order, logger, options, results));
  if (!options.dryRun && buys.length > 0) {
    await awaitFinal(broker, results, logger, options, "buy");
    const failed = results.filter(
      (r) => r.planned.side === "buy" && r.order !== null && TERMINAL_ORDER_STATUSES.has(r.order.status) && r.order.status !== "filled",
    );
    if (failed.length > 0) {
      const detail = failed.map((r) => `${r.planned.symbol}:${r.order?.status ?? "none"}`).join(", ");
      throw new ExecutionError(`Buys ended without a fill (${detail}).`, results);
    }
  }
  return results;
}

async function placeOne(
  broker: Broker,
  planned: PlannedOrder,
  logger: RunLogger,
  options: ExecuteOptions,
  resultsSoFar: readonly OrderResult[],
): Promise<OrderResult> {
  const existing = await broker.findOrderByClientOrderId(planned.clientOrderId);
  if (existing) {
    logger.log("order.already_exists", { clientOrderId: planned.clientOrderId, order: existing });
    return { planned, outcome: "already_exists", order: existing };
  }
  if (options.dryRun) {
    logger.log("order.dry_run", { planned });
    return { planned, outcome: "dry_run", order: null };
  }

  logger.log("order.submitting", { planned });
  try {
    const order = await broker.submitMarketOrder({
      symbol: planned.symbol,
      side: planned.side,
      qty: planned.qty,
      notional: planned.notional,
      clientOrderId: planned.clientOrderId,
    });
    logger.log("order.submitted", { clientOrderId: planned.clientOrderId, order });
    return { planned, outcome: "submitted", order };
  } catch (err) {
    logger.log("order.submit_failed", { clientOrderId: planned.clientOrderId, error: describeError(err) });
    // The failure may be ambiguous (timeout after the server accepted it) or a duplicate
    // client order id. Only the server can say which: look the id up before deciding.
    let found: OrderSnapshot | null;
    try {
      found = await broker.findOrderByClientOrderId(planned.clientOrderId);
    } catch (lookupErr) {
      logger.log("order.lookup_failed", { clientOrderId: planned.clientOrderId, error: describeError(lookupErr) });
      throw new ExecutionError(
        `Submit of ${planned.clientOrderId} failed and its state could not be confirmed. Check the dashboard; a rerun is safe.`,
        [...resultsSoFar, { planned, outcome: "unknown", order: null }],
      );
    }
    if (found) {
      logger.log("order.already_exists", { clientOrderId: planned.clientOrderId, order: found, afterSubmitError: true });
      return { planned, outcome: "already_exists", order: found };
    }
    throw new ExecutionError(`Order ${planned.clientOrderId} was rejected: ${describeError(err).message as string}`, resultsSoFar);
  }
}

/** Poll the given side's orders until each is final or the timeout passes. Updates `results` in place. */
async function awaitFinal(
  broker: Broker,
  results: OrderResult[],
  logger: RunLogger,
  options: ExecuteOptions,
  side: "buy" | "sell",
): Promise<void> {
  const sleep = options.sleep ?? defaultSleep;
  const now = options.now ?? Date.now;
  const deadline = now() + options.fillTimeoutMs;

  for (;;) {
    const open = results
      .map((r, i) => ({ r, i }))
      .filter(({ r }) => r.planned.side === side && r.order !== null && !TERMINAL_ORDER_STATUSES.has(r.order.status));
    if (open.length === 0) return;
    if (now() >= deadline) {
      logger.log("order.wait_timeout", { side, open: open.map(({ r }) => ({ clientOrderId: r.planned.clientOrderId, status: r.order?.status })) });
      return;
    }
    await sleep(options.pollIntervalMs);
    for (const { r, i } of open) {
      if (r.order === null) continue;
      const order = await broker.getOrder(r.order.id);
      if (order.status !== r.order.status) logger.log("order.status", { clientOrderId: r.planned.clientOrderId, status: order.status, filledQty: order.filledQty, filledAvgPrice: order.filledAvgPrice });
      results[i] = { ...r, order };
    }
  }
}
