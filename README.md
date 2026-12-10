# alpaca-sma-rebalancer

A small rule-based ETF rebalancer that runs once per trading day against an
**Alpaca paper trading** account. It's a learning project about building on
Alpaca's Trading and Market Data APIs as an outside developer. It is not a
trading strategy recommendation.

> **Disclaimer.** This trades simulated money on a paper account only. It is
> educational. Nothing here is investment advice, and nothing here claims the
> rule makes money.

## What it does

Once per trading day, while the market is open, it:

1. Fetches daily bars for five ETFs: **SPY, QQQ, IWM, EFA, TLT**.
2. Computes a 20-day and a 50-day simple moving average (SMA) for each.
3. Builds a target portfolio:
   - a symbol is **on** while SMA20 > SMA50, and **off** otherwise;
   - on symbols get equal weight, **capped at 20% of account equity** each;
   - off symbols get 0%, and whatever is left stays in cash.
4. Reads current positions and equity from the paper account.
5. Places the market orders needed to go from current to target, skipping any
   change smaller than **1% of equity** to avoid churn.
6. Writes a structured log of every input, signal, target, order and result.

The rule in one sentence: *hold each ETF only while its short-term trend is
above its long-term trend, never more than a fifth of the account in any one
of them.*

With five symbols and a 20% cap, the cap always binds, so each on symbol targets
exactly 20%. The code still implements "equal weight, then cap" in case the
universe changes.

## Architecture

```
clock ─► account ─► assets ─► bars ─► signal ─► target ─► reconcile ─► execute ─► log
 API       API        API      API      pure      pure       pure          API
```

| Stage     | File                                                     | What it does                                                                                       |
| --------- | -------------------------------------------------------- | -------------------------------------------------------------------------------------------------- |
| data      | [src/broker/alpaca.ts](src/broker/alpaca.ts)             | Wraps the official SDK behind a small `Broker` interface ([types.ts](src/broker/types.ts)).          |
| signal    | [src/strategy/signal.ts](src/strategy/signal.ts)         | SMA20 vs SMA50 per symbol: `on`, `off` or `insufficient_history`.                                   |
| target    | [src/strategy/target.ts](src/strategy/target.ts)         | Equal weight across on symbols, capped; off is 0; no signal means "leave alone".                     |
| reconcile | [src/strategy/reconcile.ts](src/strategy/reconcile.ts)   | Current vs target gives orders. Applies the threshold and rounding and assigns client order ids. Sells come first. |
| execute   | [src/execute.ts](src/execute.ts)                         | Idempotent submission, sells before buys, waits for fills, fails loudly.                            |
| log       | [src/log.ts](src/log.ts), [src/summary.ts](src/summary.ts) | JSON lines on stdout, a full run record on disk, and a readable summary on stderr.                  |
| run       | [src/run.ts](src/run.ts), [src/cli.ts](src/cli.ts)       | Wires the stages together. Handles flags, config and exit codes.                                   |

Everything under `src/strategy/` is pure: no I/O, no clock, no SDK imports. The
runner and executor depend only on the `Broker` interface, so the whole daily
flow is tested against an in-memory fake broker
([test/fakeBroker.ts](test/fakeBroker.ts)).

## Design decisions

### Idempotency: one order per (day, symbol, side)

Each order gets a deterministic `client_order_id`:

```
<strategyId>-<trading date in New York>-<symbol>-<side>
sma20-50-2026-12-10-SPY-buy
```

Alpaca's order API accepts a caller-supplied `client_order_id` of up to 128
characters, and orders can be fetched by it
(`GET /v2/orders:by_client_order_id`). The executor uses that in three places:

1. **Before submitting**, it looks the id up. If an order already exists, it
   records `already_exists` and does not submit again.
2. **If a submit fails** for any reason (a timeout, a dropped connection, a
   duplicate-id rejection), it does not retry the POST. It looks the id up
   instead. If the order is there, the earlier attempt went through. If it isn't,
   the run fails loudly.
3. **The SDK never retries order POSTs.** It retries only idempotent GETs.

So a rerun on the same day can't place a duplicate order. If the first run's
orders have filled, the rerun sees positions at target and plans nothing. If
they're still open, the rerun plans the same ids and finds them. This is the
same pattern as an idempotency key on a payments API. The id is derived from
the business intent, not generated per attempt.

The trade-off: there is at most one buy and one sell per symbol per day. A
partially filled order is not topped up the same day. That suits a daily rule.

The trading date is the New York calendar date from Alpaca's clock, not the
machine's local date, so a run near midnight UTC still gets the right id.

### Fail loudly, never half-apply silently

- Sells go first. Buys are sent only after every sell has **filled**. If a sell
  is rejected or still open at the timeout (60 s by default), no buys are sent
  and the run exits non-zero.
- A buy that ends `rejected`, `canceled` or `expired` makes the run exit
  non-zero.
- A pre-trade check refuses plans whose buys exceed buying power plus planned
  sale proceeds.
- The account must be `ACTIVE`, unblocked and in USD. Every asset must be
  `active`, `tradable` and `fractionable`.
- API errors are logged with their HTTP status, Alpaca error code and
  `X-Request-ID` (from the SDK's typed `ApiError`). Rate-limit (429) and 5xx
  responses on GETs are retried with backoff and `Retry-After`, and every
  retry is logged. The client also throttles itself to 150 requests a minute,
  well under the documented limit, though a run makes only about 15 calls.
- Every partial state is recorded in the run log, and a rerun is always safe.

### Dry run

`--dry-run` runs the full pipeline (clock, account, bars, signals, targets,
positions, plan) and looks up each planned client order id, but never submits.
`--ignore-market-hours` (only allowed together with `--dry-run`) previews a plan
while the market is closed.

### Paper only, enforced three ways

1. **Config:** `APCA_API_BASE_URL` may be unset or exactly
   `https://paper-api.alpaca.markets`. Anything else, including the live host, plain
   http, a path or a lookalike domain, makes the program refuse to start (exit 2).
2. **Client:** the SDK client is built with `paper: true`, and the code asserts it.
3. **Transport:** a request middleware blocks any request that is not HTTPS to
   `paper-api.alpaca.markets` or `data.alpaca.markets`, so credentials can't
   reach another host.

Why paper only: this is a learning project. Running it on real money would need
much more care (corporate actions, partial fills across days, tax lots, monitoring),
and that is out of scope.

### SDK vs REST

I chose the **official SDK, [`@alpacahq/alpaca-trade-api`](https://github.com/alpacahq/alpaca-trade-api-js)
(v6.3.0)**. I checked this in December 2026:

- Alpaca's [SDKs and tools](https://docs.alpaca.markets/us/docs/sdks-and-tools) page lists it as the official Node SDK.
- It's actively maintained: v6.3.0 was published on 2026-12-10, a week after 6.2.0, and it ships TypeScript declarations.
- It covers everything needed: clock, account, positions, assets, market orders
  with `notional` / `qty` and `client_order_id`, lookup by client order id, and
  paginated multi-symbol bars.
- It brings typed errors, request ids, retries limited to idempotent verbs, and a rate limiter.
- The other TypeScript SDK, `@alpacahq/typescript-sdk`, is archived. Its README
  says Alpaca no longer maintains it.

I import the REST-only entry point (`@alpacahq/alpaca-trade-api/rest`) to keep
WebSocket dependencies out. The SDK sits behind the `Broker` interface, so
switching to raw `fetch` would touch one file.

### Smaller decisions

- **Completed sessions only.** While the market is open, today's daily bar is
  still forming. Signals use bars strictly before today's New York date, so a
  10:00 run and a 15:00 rerun see the same inputs.
- **Adjusted IEX bars.** Bars are requested with `adjustment=all`, so splits and
  dividends don't fake a crossover, and with `feed=iex`. Alpaca's docs say IEX
  is the only stock feed usable without a market-data subscription. IEX closes
  can differ slightly from consolidated closes.
- **Not enough history means no trade.** If a symbol has fewer than 50 completed
  bars, it is left exactly as it is and a warning is logged. The bot doesn't
  sell on missing data.
- **Exits ignore the threshold.** "Hold only while on" means an off symbol is
  sold in full, even a small position. The exit uses the exact position quantity
  string from the API.
- **Order sizing.** Increases are notional (dollar) market orders, floored to
  cents. Reductions are fractional-quantity market orders, floored to 9
  decimals. Fractional and notional orders must be `market` / `day`. Orders under
  $1 are skipped.
- **Numbers.** API decimals arrive as strings and are parsed strictly (no silent
  `NaN`). Arithmetic uses JS numbers, rounded down explicitly at the wire
  boundary. That's fine at this scale. A real money system would use integer
  minor units or a decimal type.
- **Positions outside the universe** are reported and never touched. A short
  position aborts the run.

## Running it

Requires Node.js 22 LTS or newer, plus an Alpaca account with **paper**
API keys. Paper keys are different from live keys. Create them in the paper
section of the dashboard.

```bash
npm ci
```

```bash
cp .env.example .env   # then fill in your paper keys
```

Preview the plan without placing orders:

```bash
npm run dev -- --dry-run
```

Preview while the market is closed (evenings, weekends):

```bash
npm run dev -- --dry-run --ignore-market-hours
```

Run for real, placing paper orders:

```bash
npm run dev
```

To check idempotency, run the same command again right away. It should place
no orders.

Or build once and run the compiled output:

```bash
npm run build && npm start -- --dry-run
```

`.env` is loaded automatically if present (with Node's built-in
`process.loadEnvFile`) and is git-ignored. Variables already set in the
environment take precedence.

**Exit codes:** `0` ran, skipped (market closed), or nothing to do. `1` the run
failed (see the log). `2` bad configuration or flags, nothing was called.

**Output:**

- stdout: one JSON object per event (`run.start`, `input.clock`,
  `input.account`, `input.bars`, `decision.signal`, `decision.targets`,
  `input.positions`, `decision.plan`, `order.*`, `run.end` / `run.failed`).
- stderr: a readable summary of signals, orders and skips.
- `logs/<trading date>/<run id>.json`: the full run record.

### In GitHub Actions

- [.github/workflows/ci.yml](.github/workflows/ci.yml) runs lint, typecheck,
  tests and build on every push and pull request, on Node 22 and 24.
- [.github/workflows/rebalance.yml](.github/workflows/rebalance.yml) runs
  the bot on weekdays at 14:45 UTC (09:45 or 10:45 New York, depending on DST),
  plus a manual **Run workflow** button. Manual runs default to a dry run.
  Holidays are skipped by the bot itself via Alpaca's clock. Each run uploads
  its run record as an artifact, kept 90 days. A concurrency group keeps two
  runs from overlapping.

Setup: in the repository, go to **Settings → Secrets and variables → Actions**
and add `APCA_API_KEY_ID` and `APCA_API_SECRET_KEY` (paper keys). The workflow
pins `APCA_API_BASE_URL` to the paper URL.

GitHub may start scheduled runs late, and it disables scheduled workflows in a
repository with no activity for 60 days.

## Tests

```bash
npm test
```

```bash
npm run lint && npm run typecheck
```

- **Rule logic:** crossover on and off (including the exact-tie case), not enough
  history, the weight cap, the rebalance threshold, a no-op day, exits, rounding,
  min notional, sells before buys, and deterministic client order ids.
- **Daily flow, against a fake broker:** market closed, dry run, a real run
  followed by a rerun that places nothing (with orders filled, and with orders
  still open), a lost response recovered by client-id lookup, a rejected sell
  blocking buys, a rejected buy failing the run, today's partial bar ignored,
  and a non-fractionable asset.
- **SDK wire mapping:** the real SDK runs against a mock `fetch` (the SDK's own
  testing helper) to check paths, hosts, JSON field names, string amounts, 404
  handling and bar dating.
- **Config:** the paper-only URL check and credential loading.

## Notes on the Alpaca API

Honest notes from building against the API as an outside developer.

### From reading the docs while building (December 2026)

These come from the docs and the SDK. They have not yet been confirmed against
the live paper API.

- **Duplicate `client_order_id`.** The *Create an Order* reference documents
  the field (max 128 characters), but not what happens when an id is reused.
  The SDK's packaged guidance (`LLMS.md`) says duplicates are rejected and do not
  replay the prior response. The executor does not depend on the exact status
  code: after any submit error, it looks the id up.
- **Lookup by client order id.** The reference for
  `GET /v2/orders:by_client_order_id` documents only the 200 response. The code
  treats 404 as "not found", which is what the SDK raises as `NotFoundError`.
- **`qty` + `notional` together.** The order reference says `notional`
  "cannot work with `qty`". The fractional trading page says sending both is
  rejected with a 400, but also that entering one "nullifies" the other.
- **Fractional order types.** The order reference says `notional` works only
  with `market` / `day`. The fractional trading page lists limit, stop and
  stop-limit as supported for fractional orders. This project only uses
  `market` / `day`.
- **Bars `limit`** applies to the total number of bars across all symbols, not
  per symbol, and results come sorted by symbol. A naive multi-symbol request
  can return only the first symbol. The SDK's collector follows
  `next_page_token`.
- **Bars `feed`** defaults to `sip` in the reference, but the docs say only
  `iex` works without a subscription. So paper users have to pass it explicitly.
- **Trading API rate limit.** The reference pages I read show the
  `X-RateLimit-*` headers and a 429 response, but no numeric limit for the
  Trading API. The Market Data page states 200 requests a minute on the Basic plan.
- **Clock reference URL.** The clock endpoint (`GET /v2/clock`) is documented
  under a "legacy" page name, and the URL a newcomer would guess
  (`/reference/getclock`) returned 404.
- **401 body.** A request with invalid keys (dummy values, during development)
  returned an HTML nginx "401 Authorization Required" page, not the JSON
  `{code, message}` error body the reference describes. The SDK still raised a
  typed `AuthError`, with an `X-Request-ID`.

### From real use

<!-- Fill these in after running against your paper account. Keep them factual. -->

- **Getting started / keys:** _TODO_
- **What was clear:** _TODO_
- **What was confusing:** _TODO_
- **Error messages seen (status, code, message):** _TODO_
- **Duplicate `client_order_id`: actual status code and message:** _TODO_
- **Paper fills (timing, partial fills):** _TODO_
- **SDK experience (types, ergonomics, gaps):** _TODO_
- **Docs gaps:** _TODO_

## Results

Fill this in after one or two weeks of scheduled runs. Source: the run-record
artifacts and the paper account dashboard.

| Date | Status | Signals on | Orders placed | Rerun placed none? | Equity (close) | Notes |
| ---- | ------ | ---------- | ------------- | ------------------ | -------------- | ----- |
|      |        |            |               |                    |                |       |
|      |        |            |               |                    |                |       |
|      |        |            |               |                    |                |       |

Observations: _TODO_

## Out of scope

No backtesting, UI, database, live trading, options, crypto or MCP server.
Alpaca already publishes an official MCP server.

## License

[MIT](LICENSE)
