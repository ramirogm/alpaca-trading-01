/** The only trading host this program will talk to. */
export const PAPER_TRADING_URL = "https://paper-api.alpaca.markets";

export class ConfigError extends Error {
  override name = "ConfigError";
}

export interface Credentials {
  readonly keyId: string;
  readonly secret: string;
}

/**
 * Refuse anything but the paper trading URL. An unset value means paper (the default).
 * A trailing slash is tolerated; any other difference (live host, http, a path, a proxy) is rejected.
 */
export function assertPaperTradingUrl(value: string | undefined): void {
  if (value === undefined || value.trim() === "") return;
  const normalized = value.trim().replace(/\/+$/, "");
  if (normalized !== PAPER_TRADING_URL) {
    throw new ConfigError(
      `Refusing to start: APCA_API_BASE_URL is "${value}". This program trades on paper only and requires ${PAPER_TRADING_URL}.`,
    );
  }
}

/** Read credentials from the environment only. Never from flags or files committed to the repo. */
export function loadCredentials(env: NodeJS.ProcessEnv): Credentials {
  assertPaperTradingUrl(env.APCA_API_BASE_URL);
  const keyId = env.APCA_API_KEY_ID?.trim();
  const secret = env.APCA_API_SECRET_KEY?.trim();
  const missing = [!keyId && "APCA_API_KEY_ID", !secret && "APCA_API_SECRET_KEY"].filter(Boolean);
  if (!keyId || !secret) {
    throw new ConfigError(`Missing environment variable(s): ${missing.join(", ")}. See .env.example.`);
  }
  return { keyId, secret };
}
