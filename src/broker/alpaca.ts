import {
  Alpaca,
  ApiError,
  NotFoundError,
  TimeFrame,
  type AlpacaClientOptions,
  type trading,
} from "@alpacahq/alpaca-trade-api/rest";
import type { Credentials } from "../config.js";
import { parseDecimal, toNewYorkDate, type DailyBar, type PositionSnapshot } from "../strategy/index.js";
import type {
  AccountSnapshot,
  AssetSnapshot,
  Broker,
  ClockSnapshot,
  MarketOrderRequest,
  OrderSnapshot,
} from "./types.js";

/** Hosts the bot may send credentials to: paper trading and market data. Nothing else. */
export const ALLOWED_HOSTS: ReadonlySet<string> = new Set(["paper-api.alpaca.markets", "data.alpaca.markets"]);

/** Throws unless `url` targets the paper trading host or the market-data host over HTTPS. */
export function assertAllowedHost(url: string): void {
  const parsed = new URL(url);
  if (parsed.protocol !== "https:" || !ALLOWED_HOSTS.has(parsed.host)) {
    throw new Error(`Blocked request to "${parsed.origin}": only paper trading and market data hosts are allowed`);
  }
}

/**
 * Data feed for bars. Alpaca's docs say IEX is the only stock feed usable
 * without a market-data subscription, which is what a free paper account has.
 */
const BARS_FEED = "iex";

export interface AlpacaBrokerOptions {
  /** Called on each automatic retry of an idempotent request (429 / 5xx / network). */
  readonly onRetry?: (event: { method: string; url: string; attempt: number; status?: number; delayMs: number }) => void;
  /** Overrides for tests (e.g. a mock fetch). */
  readonly clientOverrides?: Partial<AlpacaClientOptions>;
}

/** Broker backed by Alpaca's official SDK, pinned to the paper environment. */
export class AlpacaBroker implements Broker {
  private readonly alpaca: Alpaca;

  constructor(credentials: Credentials, options: AlpacaBrokerOptions = {}) {
    this.alpaca = new Alpaca({
      keyId: credentials.keyId,
      secret: credentials.secret,
      paper: true,
      timeoutMs: 30_000,
      // The SDK retries only idempotent verbs (GET/HEAD/...), never order POSTs.
      retry: {
        maxRetries: 3,
        retryDelayMs: 500,
        maxDelayMs: 10_000,
        respectRetryAfter: true,
        onRetry: (e) => options.onRetry?.({ method: e.method, url: e.url, attempt: e.attempt, status: e.status, delayMs: e.delayMs }),
      },
      // Client-side throttle, under the 200 requests/minute documented for the free market-data plan.
      rateLimit: { maxRequests: 150, intervalMs: 60_000 },
      // Defense in depth: no request leaves for a host other than paper trading or market data.
      middleware: [
        {
          pre: (ctx) => {
            try {
              assertAllowedHost(ctx.url);
              return Promise.resolve();
            } catch (err) {
              return Promise.reject(err instanceof Error ? err : new Error(String(err)));
            }
          },
        },
      ],
      ...options.clientOverrides,
    });
    if (!this.alpaca.paper) throw new Error("Invariant: Alpaca client is not in paper mode");
  }

  async getClock(): Promise<ClockSnapshot> {
    // GET /v2/clock
    const c = await this.alpaca.trading.clock.legacyClock();
    return { timestamp: c.timestamp, isOpen: c.isOpen, nextOpen: c.nextOpen, nextClose: c.nextClose };
  }

  async getAccount(): Promise<AccountSnapshot> {
    // GET /v2/account
    const a = await this.alpaca.trading.account.getAccount();
    return {
      status: a.status,
      currency: a.currency ?? "",
      equity: parseDecimal(a.equity, "account.equity"),
      cash: parseDecimal(a.cash, "account.cash"),
      buyingPower: parseDecimal(a.buyingPower, "account.buying_power"),
      tradingBlocked: a.tradingBlocked ?? false,
      accountBlocked: a.accountBlocked ?? false,
    };
  }

  async getPositions(): Promise<PositionSnapshot[]> {
    // GET /v2/positions
    const positions = await this.alpaca.trading.positions.getAllOpenPositions();
    return positions.map((p) => ({
      symbol: p.symbol,
      qty: p.qty,
      marketValue: parseDecimal(p.marketValue, `${p.symbol}.market_value`),
      currentPrice: parseDecimal(p.currentPrice, `${p.symbol}.current_price`),
      side: p.side === "short" ? "short" : "long",
    }));
  }

  async getAsset(symbol: string): Promise<AssetSnapshot> {
    // GET /v2/assets/{symbol}
    const a = await this.alpaca.trading.assets.getV2AssetsSymbolOrAssetId({ symbolOrAssetId: symbol });
    return { symbol: a.symbol, status: a.status, tradable: a.tradable, fractionable: a.fractionable };
  }

  async getDailyBars(symbols: readonly string[], start: string, end: Date): Promise<Record<string, DailyBar[]>> {
    // GET https://data.alpaca.markets/v2/stocks/bars (the SDK follows next_page_token).
    const bySymbol = await this.alpaca.marketData.getStockBars({
      symbols: [...symbols],
      timeframe: TimeFrame.Day,
      start: new Date(`${start}T00:00:00Z`),
      end,
      adjustment: "all",
      feed: BARS_FEED,
      limit: 10_000,
    });
    const out: Record<string, DailyBar[]> = {};
    for (const symbol of symbols) {
      out[symbol] = (bySymbol[symbol] ?? []).map((b) => ({ date: toNewYorkDate(b.timestamp), close: b.close }));
    }
    return out;
  }

  async findOrderByClientOrderId(clientOrderId: string): Promise<OrderSnapshot | null> {
    // GET /v2/orders:by_client_order_id?client_order_id=...
    try {
      return toOrderSnapshot(await this.alpaca.trading.orders.getOrderByClientOrderId({ clientOrderId }));
    } catch (err) {
      if (err instanceof NotFoundError) return null;
      throw err;
    }
  }

  async submitMarketOrder(order: MarketOrderRequest): Promise<OrderSnapshot> {
    // POST /v2/orders, type=market, time_in_force=day (required for fractional and notional orders).
    const common = { symbol: order.symbol, side: order.side, timeInForce: "day", clientOrderId: order.clientOrderId } as const;
    let placed: trading.Order;
    if (order.notional !== undefined && order.qty === undefined) {
      placed = await this.alpaca.trading.orders.market({ ...common, notional: order.notional });
    } else if (order.qty !== undefined && order.notional === undefined) {
      placed = await this.alpaca.trading.orders.market({ ...common, qty: order.qty });
    } else {
      throw new Error(`Order ${order.clientOrderId} must have exactly one of qty or notional`);
    }
    return toOrderSnapshot(placed);
  }

  async getOrder(orderId: string): Promise<OrderSnapshot> {
    // GET /v2/orders/{order_id}
    return toOrderSnapshot(await this.alpaca.trading.orders.getOrderByOrderID({ orderId }));
  }
}

function toOrderSnapshot(o: trading.Order): OrderSnapshot {
  if (!o.id) throw new Error("Order response has no id");
  return {
    id: o.id,
    clientOrderId: o.clientOrderId ?? "",
    symbol: o.symbol ?? "",
    side: o.side ?? "",
    status: o.status ?? "unknown",
    qty: o.qty ?? null,
    notional: o.notional,
    filledQty: o.filledQty ?? null,
    filledAvgPrice: o.filledAvgPrice ?? null,
    submittedAt: o.submittedAt?.toISOString() ?? null,
  };
}

/** Flatten an SDK error into loggable fields, including Alpaca's request id. */
export function describeError(err: unknown): Record<string, unknown> {
  if (err instanceof ApiError) {
    return {
      kind: err.name,
      status: err.status,
      code: err.code,
      message: compactMessage(err.message),
      requestId: err.requestId,
      retryAfterMs: err.retryAfterMs,
    };
  }
  if (err instanceof Error) return { kind: err.name, message: compactMessage(err.message) };
  return { kind: "unknown", message: String(err) };
}

/** Error bodies are not always JSON (a 401 can come back as an HTML page): strip tags, collapse whitespace, cap length. */
export function compactMessage(message: string, max = 300): string {
  const text = message.replace(/<[^>]*>/g, " ").replace(/\s+/g, " ").trim();
  return text.length > max ? `${text.slice(0, max)}...` : text;
}
