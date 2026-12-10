import { existsSync } from "node:fs";
import { parseArgs } from "node:util";
import { AlpacaBroker } from "./broker/alpaca.js";
import { ConfigError, loadCredentials } from "./config.js";
import { RunLogger } from "./log.js";
import { runOnce, type RunStatus } from "./run.js";
import { DEFAULT_PARAMS } from "./strategy/index.js";
import { formatSummary } from "./summary.js";

const USAGE = `Usage: npm start -- [options]   (or: npm run dev -- [options])

Runs the SMA20/SMA50 ETF rebalancer once against an Alpaca PAPER account.

Options:
  --dry-run               Compute and log everything; place no orders.
  --ignore-market-hours   With --dry-run only: build a plan even when the market is closed.
  --log-dir <dir>         Where to write the run record (default: logs).
  --fill-timeout <sec>    How long to wait for orders to fill (default: 60).
  -h, --help              Show this help.

Environment: APCA_API_KEY_ID, APCA_API_SECRET_KEY (paper keys), optional APCA_API_BASE_URL
(must be https://paper-api.alpaca.markets). A local .env file is loaded if present.`;

const EXIT: Record<RunStatus, number> = {
  skipped_market_closed: 0,
  no_orders: 0,
  dry_run: 0,
  executed: 0,
  failed: 1,
};

async function main(): Promise<number> {
  const { values } = parseArgs({
    options: {
      "dry-run": { type: "boolean", default: false },
      "ignore-market-hours": { type: "boolean", default: false },
      "log-dir": { type: "string", default: "logs" },
      "fill-timeout": { type: "string", default: "60" },
      help: { type: "boolean", short: "h", default: false },
    },
    strict: true,
  });
  if (values.help) {
    console.log(USAGE);
    return 0;
  }
  const dryRun = values["dry-run"];
  const ignoreMarketHours = values["ignore-market-hours"];
  if (ignoreMarketHours && !dryRun) {
    console.error("--ignore-market-hours requires --dry-run");
    return 2;
  }
  const fillTimeoutSec = Number(values["fill-timeout"]);
  if (!Number.isFinite(fillTimeoutSec) || fillTimeoutSec < 0) {
    console.error("--fill-timeout must be a non-negative number of seconds");
    return 2;
  }

  if (existsSync(".env")) process.loadEnvFile(".env");
  const credentials = loadCredentials(process.env);

  const logger = new RunLogger();
  const broker = new AlpacaBroker(credentials, {
    onRetry: (e) => {
      logger.log("api.retry", e);
    },
  });

  const result = await runOnce(broker, DEFAULT_PARAMS, logger, {
    dryRun,
    ignoreMarketHours,
    fillTimeoutMs: fillTimeoutSec * 1000,
    pollIntervalMs: 2000,
  });

  const file = await logger.writeRecord(values["log-dir"], result.tradingDate ?? "undated", {
    status: result.status,
    dryRun,
    tradingDate: result.tradingDate,
  });
  console.error(`\n${formatSummary(result)}\n\nRun record: ${file}`);
  return EXIT[result.status];
}

main().then(
  (code) => {
    process.exitCode = code;
  },
  (err: unknown) => {
    if (err instanceof ConfigError) {
      console.error(err.message);
      process.exitCode = 2;
      return;
    }
    console.error(err);
    process.exitCode = 1;
  },
);
