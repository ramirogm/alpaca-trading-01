import { beforeEach, describe, expect, it } from "vitest";
import { RunLogger } from "../src/log.js";
import { runOnce, type RunOptions } from "../src/run.js";
import { DEFAULT_PARAMS } from "../src/strategy/index.js";
import { FakeBroker } from "./fakeBroker.js";
import { barsFromCloses, ramp } from "./helpers.js";

const PRICES = { SPY: 500, QQQ: 400, IWM: 200, EFA: 80, TLT: 90 };
const up = () => barsFromCloses(ramp(80, 100, 1));
const down = () => barsFromCloses(ramp(80, 200, -1));

const OPTS: RunOptions = { dryRun: false, ignoreMarketHours: false, fillTimeoutMs: 0, pollIntervalMs: 0, sleep: () => Promise.resolve() };
const quietLogger = () => new RunLogger(() => new Date("2026-12-10T15:00:00Z"), null);

let broker: FakeBroker;
beforeEach(() => {
  // SPY, QQQ, EFA trending up (on); IWM, TLT trending down (off).
  broker = new FakeBroker(PRICES, { SPY: up(), QQQ: up(), EFA: up(), IWM: down(), TLT: down() });
});

describe("runOnce", () => {
  it("skips the run when the market is closed", async () => {
    broker.clock = { ...broker.clock, isOpen: false };
    const result = await runOnce(broker, DEFAULT_PARAMS, quietLogger(), OPTS);
    expect(result.status).toBe("skipped_market_closed");
    expect(broker.submitCalls).toEqual([]);
  });

  it("dry run computes the plan and places nothing", async () => {
    const logger = quietLogger();
    const result = await runOnce(broker, DEFAULT_PARAMS, logger, { ...OPTS, dryRun: true });
    expect(result.status).toBe("dry_run");
    expect(result.plan?.orders.map((o) => `${o.side}:${o.symbol}:${o.notional ?? ""}`)).toEqual([
      "buy:SPY:20000.00",
      "buy:QQQ:20000.00",
      "buy:EFA:20000.00",
    ]);
    expect(result.results?.every((r) => r.outcome === "dry_run")).toBe(true);
    expect(broker.submitCalls).toEqual([]);
    const events = logger.all().map((e) => e.event);
    expect(events).toEqual(expect.arrayContaining(["input.clock", "input.account", "input.bars", "decision.signal", "decision.targets", "decision.plan", "order.dry_run", "run.end"]));
  });

  it("dry run can preview a plan while the market is closed, but a real run cannot", async () => {
    broker.clock = { ...broker.clock, isOpen: false };
    const dry = await runOnce(broker, DEFAULT_PARAMS, quietLogger(), { ...OPTS, dryRun: true, ignoreMarketHours: true });
    expect(dry.status).toBe("dry_run");
    await expect(runOnce(broker, DEFAULT_PARAMS, quietLogger(), { ...OPTS, ignoreMarketHours: true })).rejects.toThrow(/only allowed with --dry-run/);
  });

  it("places orders, and an immediate second run places none", async () => {
    const first = await runOnce(broker, DEFAULT_PARAMS, quietLogger(), OPTS);
    expect(first.status).toBe("executed");
    expect(broker.submitCalls).toHaveLength(3);
    expect(broker.holdings.get("SPY")).toBeCloseTo(40);

    const second = await runOnce(broker, DEFAULT_PARAMS, quietLogger(), OPTS);
    expect(second.status).toBe("no_orders");
    expect(broker.submitCalls).toHaveLength(3);
  });

  it("does not resubmit on a rerun while earlier orders are still open", async () => {
    broker.fillMode = "never";
    await runOnce(broker, DEFAULT_PARAMS, quietLogger(), OPTS);
    expect(broker.submitCalls).toHaveLength(3);

    const second = await runOnce(broker, DEFAULT_PARAMS, quietLogger(), OPTS);
    expect(second.status).toBe("executed");
    expect(second.results?.every((r) => r.outcome === "already_exists")).toBe(true);
    expect(broker.submitCalls).toHaveLength(3);
  });

  it("exits off positions first and buys only after the sells fill", async () => {
    broker.holdings.set("TLT", 100);
    broker.cash -= 9_000;
    const result = await runOnce(broker, DEFAULT_PARAMS, quietLogger(), OPTS);
    expect(result.status).toBe("executed");
    expect(broker.submitCalls.map((c) => `${c.side}:${c.symbol}`)).toEqual(["sell:TLT", "buy:SPY", "buy:QQQ", "buy:EFA"]);
    expect(broker.holdings.get("TLT")).toBe(0);
  });

  it("does not place buys when a sell is rejected, and reports failure", async () => {
    broker.holdings.set("TLT", 100);
    broker.fillModeBySymbol.set("TLT", "reject");
    const result = await runOnce(broker, DEFAULT_PARAMS, quietLogger(), OPTS);
    expect(result.status).toBe("failed");
    expect(result.error?.message).toMatch(/Sells not filled \(TLT:rejected\); buys were not placed/);
    expect(broker.submitCalls.map((c) => c.symbol)).toEqual(["TLT"]);
  });

  it("reports failure when a buy ends rejected", async () => {
    broker.fillModeBySymbol.set("QQQ", "reject");
    const result = await runOnce(broker, DEFAULT_PARAMS, quietLogger(), OPTS);
    expect(result.status).toBe("failed");
    expect(result.error?.message).toMatch(/QQQ:rejected/);
  });

  it("treats a lost response as success once the order is found by client order id", async () => {
    broker.loseResponseFor.add("SPY");
    const logger = quietLogger();
    const result = await runOnce(broker, DEFAULT_PARAMS, logger, OPTS);
    expect(result.status).toBe("executed");
    expect(result.results?.find((r) => r.planned.symbol === "SPY")?.outcome).toBe("already_exists");
    expect(broker.submitCalls).toHaveLength(3);
    expect(logger.all().some((e) => e.event === "order.submit_failed")).toBe(true);
  });

  it("leaves a symbol with insufficient history untouched", async () => {
    broker.bars.SPY = barsFromCloses(ramp(30, 100, 1));
    broker.holdings.set("SPY", 10);
    broker.cash -= 5_000;
    const result = await runOnce(broker, DEFAULT_PARAMS, quietLogger(), OPTS);
    expect(result.signals?.find((s) => s.symbol === "SPY")?.state).toBe("insufficient_history");
    expect(broker.submitCalls.map((c) => c.symbol)).not.toContain("SPY");
    expect(broker.holdings.get("SPY")).toBe(10);
  });

  it("ignores today's still-forming bar", async () => {
    broker.bars.SPY = [...up(), { date: "2026-12-10", close: 1 }];
    const logger = quietLogger();
    await runOnce(broker, DEFAULT_PARAMS, logger, { ...OPTS, dryRun: true });
    const spyBars = logger.all().find((e) => e.event === "input.bars" && e.symbol === "SPY");
    expect(spyBars?.last).toBe("2026-12-09");
  });

  it("fails loudly when an asset is not fractionable", async () => {
    broker.assets.set("EFA", { fractionable: false });
    const result = await runOnce(broker, DEFAULT_PARAMS, quietLogger(), OPTS);
    expect(result.status).toBe("failed");
    expect(result.error?.message).toMatch(/EFA is not usable/);
    expect(broker.submitCalls).toEqual([]);
  });
});
