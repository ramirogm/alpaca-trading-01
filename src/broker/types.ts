import type { DailyBar, OrderSide, PositionSnapshot } from "../strategy/index.js";

/**
 * The narrow slice of Alpaca the bot needs. The runner and executor depend on
 * this interface only, so they can be tested against an in-memory fake.
 */
export interface Broker {
  getClock(): Promise<ClockSnapshot>;
  getAccount(): Promise<AccountSnapshot>;
  getPositions(): Promise<PositionSnapshot[]>;
  getAsset(symbol: string): Promise<AssetSnapshot>;
  /** Daily bars for [start, end], keyed by symbol. */
  getDailyBars(symbols: readonly string[], start: string, end: Date): Promise<Record<string, DailyBar[]>>;
  /** The order with this client order id, or null if the API reports none. */
  findOrderByClientOrderId(clientOrderId: string): Promise<OrderSnapshot | null>;
  submitMarketOrder(order: MarketOrderRequest): Promise<OrderSnapshot>;
  getOrder(orderId: string): Promise<OrderSnapshot>;
}

export interface ClockSnapshot {
  readonly timestamp: Date;
  readonly isOpen: boolean;
  readonly nextOpen: Date;
  readonly nextClose: Date;
}

export interface AccountSnapshot {
  readonly status: string;
  readonly currency: string;
  readonly equity: number;
  readonly cash: number;
  readonly buyingPower: number;
  readonly tradingBlocked: boolean;
  readonly accountBlocked: boolean;
}

export interface AssetSnapshot {
  readonly symbol: string;
  readonly status: string;
  readonly tradable: boolean;
  readonly fractionable: boolean;
}

export interface MarketOrderRequest {
  readonly symbol: string;
  readonly side: OrderSide;
  readonly qty?: string;
  readonly notional?: string;
  readonly clientOrderId: string;
}

export interface OrderSnapshot {
  readonly id: string;
  readonly clientOrderId: string;
  readonly symbol: string;
  readonly side: string;
  readonly status: string;
  readonly qty: string | null;
  readonly notional: string | null;
  readonly filledQty: string | null;
  readonly filledAvgPrice: string | null;
  readonly submittedAt: string | null;
}

/** Order states after which nothing more will happen to the order. */
export const TERMINAL_ORDER_STATUSES: ReadonlySet<string> = new Set([
  "filled",
  "canceled",
  "expired",
  "rejected",
  "done_for_day",
  "replaced",
]);
