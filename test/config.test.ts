import { describe, expect, it } from "vitest";
import { ConfigError, PAPER_TRADING_URL, assertPaperTradingUrl, loadCredentials } from "../src/config.js";

describe("paper-only configuration", () => {
  it("accepts the paper URL, with or without a trailing slash, or no URL at all", () => {
    expect(() => {
      assertPaperTradingUrl(PAPER_TRADING_URL);
    }).not.toThrow();
    expect(() => {
      assertPaperTradingUrl(`${PAPER_TRADING_URL}/`);
    }).not.toThrow();
    expect(() => {
      assertPaperTradingUrl(undefined);
    }).not.toThrow();
  });

  it.each([
    "https://api.alpaca.markets",
    "http://paper-api.alpaca.markets",
    "https://paper-api.alpaca.markets/v2",
    "https://paper-api.alpaca.markets.evil.example",
    "https://localhost:8080",
  ])("refuses to start with %s", (url) => {
    expect(() => {
      assertPaperTradingUrl(url);
    }).toThrow(ConfigError);
    expect(() => loadCredentials({ APCA_API_KEY_ID: "k", APCA_API_SECRET_KEY: "s", APCA_API_BASE_URL: url })).toThrow(
      /paper only/,
    );
  });

  it("reads credentials from the environment and names what is missing", () => {
    expect(loadCredentials({ APCA_API_KEY_ID: " k ", APCA_API_SECRET_KEY: "s" })).toEqual({ keyId: "k", secret: "s" });
    expect(() => loadCredentials({ APCA_API_KEY_ID: "k" })).toThrow(/APCA_API_SECRET_KEY/);
    expect(() => loadCredentials({})).toThrow(/APCA_API_KEY_ID, APCA_API_SECRET_KEY/);
  });
});
