import type {
  AccountSnapshot,
  AssetSnapshot,
  Broker,
  ClockSnapshot,
  MarketOrderRequest,
  OrderSnapshot,
} from "../src/broker/types.js";
import type { DailyBar, PositionSnapshot } from "../src/strategy/index.js";

export type FillMode = "immediate" | "never" | "reject";

/**
 * In-memory broker that behaves like the parts of Alpaca the bot relies on:
 * duplicate client order ids are rejected, market orders fill at the current
 * price (or stay open, or get rejected), and fills move cash and positions.
 */
export class FakeBroker implements Broker {
  clock: ClockSnapshot = {
    timestamp: new Date("2026-12-10T15:00:00Z"),
    isOpen: true,
    nextOpen: new Date("2026-12-11T14:30:00Z"),
    nextClose: new Date("2026-12-10T21:00:00Z"),
  };
  cash: number;
  holdings = new Map<string, number>();
  orders = new Map<string, OrderSnapshot>();
  submitCalls: MarketOrderRequest[] = [];
  fillMode: FillMode = "immediate";
  /** Per-symbol override of fillMode. */
  fillModeBySymbol = new Map<string, FillMode>();
  /** Accept the order, then throw as if the response was lost (network timeout). */
  loseResponseFor = new Set<string>();
  assets = new Map<string, Partial<AssetSnapshot>>();

  constructor(
    readonly prices: Record<string, number>,
    readonly bars: Record<string, DailyBar[]>,
    startingCash = 100_000,
  ) {
    this.cash = startingCash;
  }

  private equity(): number {
    let e = this.cash;
    for (const [s, q] of this.holdings) e += q * (this.prices[s] ?? 0);
    return e;
  }

  getClock(): Promise<ClockSnapshot> {
    return Promise.resolve(this.clock);
  }

  getAccount(): Promise<AccountSnapshot> {
    return Promise.resolve({
      status: "ACTIVE",
      currency: "USD",
      equity: this.equity(),
      cash: this.cash,
      buyingPower: this.cash * 2,
      tradingBlocked: false,
      accountBlocked: false,
    });
  }

  getPositions(): Promise<PositionSnapshot[]> {
    return Promise.resolve(
      [...this.holdings]
        .filter(([, q]) => q > 0)
        .map(([symbol, q]) => ({
          symbol,
          qty: String(q),
          currentPrice: this.prices[symbol] ?? 0,
          marketValue: q * (this.prices[symbol] ?? 0),
          side: "long" as const,
        })),
    );
  }

  getAsset(symbol: string): Promise<AssetSnapshot> {
    return Promise.resolve({ symbol, status: "active", tradable: true, fractionable: true, ...this.assets.get(symbol) });
  }

  getDailyBars(symbols: readonly string[]): Promise<Record<string, DailyBar[]>> {
    const out: Record<string, DailyBar[]> = {};
    for (const s of symbols) out[s] = this.bars[s] ?? [];
    return Promise.resolve(out);
  }

  findOrderByClientOrderId(clientOrderId: string): Promise<OrderSnapshot | null> {
    return Promise.resolve(this.orders.get(clientOrderId) ?? null);
  }

  submitMarketOrder(req: MarketOrderRequest): Promise<OrderSnapshot> {
    this.submitCalls.push(req);
    if (this.orders.has(req.clientOrderId)) {
      return Promise.reject(new Error("client_order_id must be unique"));
    }
    const mode = this.fillModeBySymbol.get(req.symbol) ?? this.fillMode;
    const price = this.prices[req.symbol] ?? 0;
    const qty = req.qty !== undefined ? Number(req.qty) : Number(req.notional) / price;
    let status = "accepted";
    if (mode === "reject") status = "rejected";
    if (mode === "immediate") {
      status = "filled";
      const signed = req.side === "buy" ? qty : -qty;
      this.holdings.set(req.symbol, (this.holdings.get(req.symbol) ?? 0) + signed);
      this.cash -= signed * price;
    }
    const order: OrderSnapshot = {
      id: `id-${req.clientOrderId}`,
      clientOrderId: req.clientOrderId,
      symbol: req.symbol,
      side: req.side,
      status,
      qty: req.qty ?? null,
      notional: req.notional ?? null,
      filledQty: status === "filled" ? String(qty) : "0",
      filledAvgPrice: status === "filled" ? String(price) : null,
      submittedAt: this.clock.timestamp.toISOString(),
    };
    this.orders.set(req.clientOrderId, order);
    if (this.loseResponseFor.has(req.symbol)) return Promise.reject(new Error("socket hang up"));
    return Promise.resolve(order);
  }

  getOrder(orderId: string): Promise<OrderSnapshot> {
    const found = [...this.orders.values()].find((o) => o.id === orderId);
    if (!found) return Promise.reject(new Error(`no order ${orderId}`));
    return Promise.resolve(found);
  }
}
