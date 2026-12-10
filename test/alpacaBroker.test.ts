import { mockFetch, type MockRequest } from "@alpacahq/alpaca-trade-api/testing";
import { describe, expect, it } from "vitest";
import { AlpacaBroker, assertAllowedHost, compactMessage } from "../src/broker/alpaca.js";

/**
 * These tests run the real SDK against a mock fetch, to check what goes on the
 * wire (paths, field names, string amounts) and how responses are mapped.
 */
const CREDS = { keyId: "test-key", secret: "test-secret" };

const orderJson = (over: Record<string, unknown> = {}) => ({
  id: "0b7c7c7e-0000-4000-8000-000000000001",
  client_order_id: "sma20-50-2026-12-10-SPY-buy",
  symbol: "SPY",
  side: "buy",
  type: "market",
  time_in_force: "day",
  status: "accepted",
  qty: null,
  notional: "20000.00",
  filled_qty: "0",
  filled_avg_price: null,
  submitted_at: "2026-12-10T15:00:01Z",
  ...over,
});

function brokerWith(routes: Parameters<typeof mockFetch>[0], seen: MockRequest[] = []) {
  const fetchApi = mockFetch(routes, {
    fallback: (req) => {
      seen.push(req);
      return new Response(JSON.stringify({ code: 40410000, message: "not found" }), { status: 404 });
    },
  });
  return new AlpacaBroker(CREDS, { clientOverrides: { fetchApi, retry: false, rateLimit: false } });
}

describe("AlpacaBroker (SDK wire mapping)", () => {
  it("talks to the paper host and sends a notional market day order with the client order id", async () => {
    const seen: MockRequest[] = [];
    const broker = brokerWith([
      {
        method: "POST",
        path: "/v2/orders",
        respond: (req) => {
          seen.push(req);
          return orderJson();
        },
      },
    ]);
    const order = await broker.submitMarketOrder({
      symbol: "SPY",
      side: "buy",
      notional: "20000.00",
      clientOrderId: "sma20-50-2026-12-10-SPY-buy",
    });

    expect(seen).toHaveLength(1);
    const req = seen[0];
    expect(req?.url.host).toBe("paper-api.alpaca.markets");
    const body = JSON.parse(req?.init?.body as string) as Record<string, unknown>;
    expect(body).toMatchObject({
      symbol: "SPY",
      side: "buy",
      type: "market",
      time_in_force: "day",
      notional: "20000.00",
      client_order_id: "sma20-50-2026-12-10-SPY-buy",
    });
    expect(body).not.toHaveProperty("qty");
    expect(new Headers(req?.init?.headers).get("APCA-API-KEY-ID")).toBe("test-key");
    expect(order).toMatchObject({ clientOrderId: "sma20-50-2026-12-10-SPY-buy", status: "accepted", notional: "20000.00" });
  });

  it("sends sell quantities as exact decimal strings", async () => {
    const seen: MockRequest[] = [];
    const broker = brokerWith([
      {
        method: "POST",
        path: "/v2/orders",
        respond: (req) => {
          seen.push(req);
          return orderJson({ side: "sell", qty: "1.234567891", notional: null });
        },
      },
    ]);
    await broker.submitMarketOrder({ symbol: "TLT", side: "sell", qty: "1.234567891", clientOrderId: "x-2026-12-10-TLT-sell" });
    const body = JSON.parse(seen[0]?.init?.body as string) as Record<string, unknown>;
    expect(body.qty).toBe("1.234567891");
    expect(body).not.toHaveProperty("notional");
  });

  it("looks orders up by client order id and maps 404 to null", async () => {
    const broker = brokerWith([
      {
        method: "GET",
        path: "/v2/orders:by_client_order_id",
        respond: (req) =>
          req.url.searchParams.get("client_order_id") === "known"
            ? orderJson({ client_order_id: "known", status: "filled" })
            : new Response(JSON.stringify({ code: 40410000, message: "order not found" }), { status: 404 }),
      },
    ]);
    expect((await broker.findOrderByClientOrderId("known"))?.status).toBe("filled");
    expect(await broker.findOrderByClientOrderId("unknown")).toBeNull();
  });

  it("does not swallow other lookup errors", async () => {
    const broker = brokerWith([
      { method: "GET", path: "/v2/orders:by_client_order_id", status: 500, body: { code: 50010000, message: "internal" } },
    ]);
    await expect(broker.findOrderByClientOrderId("x")).rejects.toThrow();
  });

  it("parses account decimals and positions", async () => {
    const broker = brokerWith([
      {
        path: "/v2/account",
        body: {
          id: "acc",
          status: "ACTIVE",
          currency: "USD",
          equity: "100000.5",
          cash: "40000",
          buying_power: "80000",
          trading_blocked: false,
          account_blocked: false,
        },
      },
      {
        path: "/v2/positions",
        body: [
          {
            asset_id: "a",
            symbol: "SPY",
            exchange: "ARCA",
            asset_class: "us_equity",
            avg_entry_price: "490",
            qty: "40.5",
            side: "long",
            market_value: "20250",
            cost_basis: "19845",
            unrealized_pl: "405",
            unrealized_plpc: "0.02",
            unrealized_intraday_pl: "0",
            unrealized_intraday_plpc: "0",
            current_price: "500",
            lastday_price: "499",
            change_today: "0.002",
            asset_marginable: true,
          },
        ],
      },
    ]);
    expect(await broker.getAccount()).toEqual({
      status: "ACTIVE",
      currency: "USD",
      equity: 100_000.5,
      cash: 40_000,
      buyingPower: 80_000,
      tradingBlocked: false,
      accountBlocked: false,
    });
    expect(await broker.getPositions()).toEqual([{ symbol: "SPY", qty: "40.5", marketValue: 20_250, currentPrice: 500, side: "long" }]);
  });

  it("requests adjusted IEX daily bars from the data host and dates them in New York", async () => {
    const seen: MockRequest[] = [];
    const broker = brokerWith([
      {
        method: "GET",
        path: "/v2/stocks/bars",
        respond: (req) => {
          seen.push(req);
          return {
            bars: {
              SPY: [
                { t: "2026-12-08T05:00:00Z", o: 1, h: 1, l: 1, c: 600.5, v: 10, n: 1, vw: 1 },
                { t: "2026-12-09T05:00:00Z", o: 1, h: 1, l: 1, c: 601.25, v: 10, n: 1, vw: 1 },
              ],
            },
            next_page_token: null,
          };
        },
      },
    ]);
    const bars = await broker.getDailyBars(["SPY", "QQQ"], "2026-08-12", new Date("2026-12-10T15:00:00Z"));
    expect(bars).toEqual({
      SPY: [
        { date: "2026-12-08", close: 600.5 },
        { date: "2026-12-09", close: 601.25 },
      ],
      QQQ: [],
    });
    const q = seen[0]?.url;
    expect(q?.host).toBe("data.alpaca.markets");
    expect(q?.searchParams.get("timeframe")).toBe("1Day");
    expect(q?.searchParams.get("feed")).toBe("iex");
    expect(q?.searchParams.get("adjustment")).toBe("all");
    expect(q?.searchParams.get("symbols")).toBe("SPY,QQQ");
  });

  it("maps the market clock", async () => {
    const broker = brokerWith([
      {
        path: "/v2/clock",
        body: {
          timestamp: "2026-12-10T10:15:00-05:00",
          is_open: true,
          next_open: "2026-12-11T09:30:00-05:00",
          next_close: "2026-12-10T16:00:00-05:00",
        },
      },
    ]);
    const clock = await broker.getClock();
    expect(clock.isOpen).toBe(true);
    expect(clock.timestamp.toISOString()).toBe("2026-12-10T15:15:00.000Z");
  });
});

describe("assertAllowedHost", () => {
  it("allows only the paper trading and market data hosts over https", () => {
    expect(() => {
      assertAllowedHost("https://paper-api.alpaca.markets/v2/account");
    }).not.toThrow();
    expect(() => {
      assertAllowedHost("https://data.alpaca.markets/v2/stocks/bars");
    }).not.toThrow();
    expect(() => {
      assertAllowedHost("https://api.alpaca.markets/v2/orders");
    }).toThrow(/Blocked/);
    expect(() => {
      assertAllowedHost("http://paper-api.alpaca.markets/v2/orders");
    }).toThrow(/Blocked/);
  });
});

describe("compactMessage", () => {
  it("strips HTML error pages down to their text", () => {
    const html = "<html>\r\n<head><title>401 Authorization Required</title></head>\r\n<body>\r\n<center><h1>401 Authorization Required</h1></center>\r\n</body>\r\n</html>\r\n";
    expect(compactMessage(html)).toBe("401 Authorization Required 401 Authorization Required");
    expect(compactMessage("x".repeat(400))).toHaveLength(303);
  });
});
