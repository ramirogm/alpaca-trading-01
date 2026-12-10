import type { RunResult } from "./run.js";

const usd = (n: number) => n.toLocaleString("en-US", { style: "currency", currency: "USD" });
const fmt = (n: number | null | undefined, d = 2) => (n === null || n === undefined ? "-" : n.toFixed(d));

/** Human-readable summary of a run, for the terminal and the Actions log. */
export function formatSummary(result: RunResult): string {
  const lines: string[] = [];
  lines.push(`Run status: ${result.status}${result.tradingDate ? ` (trading date ${result.tradingDate})` : ""}`);

  if (result.signals) {
    lines.push("", "Signals");
    lines.push(`  ${"symbol".padEnd(6)} ${"state".padEnd(21)} ${"sma20".padStart(10)} ${"sma50".padStart(10)}  last bar`);
    for (const s of result.signals) {
      lines.push(
        `  ${s.symbol.padEnd(6)} ${s.state.padEnd(21)} ${fmt(s.smaShort).padStart(10)} ${fmt(s.smaLong).padStart(10)}  ${s.lastBarDate ?? "-"}`,
      );
    }
  }

  if (result.plan) {
    const p = result.plan;
    lines.push("", `Equity ${usd(p.equity)}; rebalance threshold ${usd(p.thresholdValue)}`);
    lines.push("", "Orders");
    if (p.orders.length === 0) lines.push("  none");
    for (const o of p.orders) {
      const size = o.notional !== undefined ? `$${o.notional}` : `${o.qty ?? "?"} sh`;
      const r = result.results?.find((x) => x.planned.clientOrderId === o.clientOrderId);
      const state = r ? `${r.outcome}${r.order ? ` / ${r.order.status}` : ""}` : "not attempted";
      lines.push(
        `  ${o.side.padEnd(4)} ${o.symbol.padEnd(5)} ${size.padEnd(18)} ${o.reason.padEnd(8)} ${usd(o.currentValue)} -> ${usd(o.targetValue)}  [${state}]  ${o.clientOrderId}`,
      );
    }
    if (p.skipped.length > 0) {
      lines.push("", "Skipped");
      for (const s of p.skipped) {
        lines.push(
          `  ${s.symbol.padEnd(5)} ${s.reason.padEnd(18)} current ${usd(s.currentValue)} target ${s.targetValue === null ? "-" : usd(s.targetValue)}`,
        );
      }
    }
  }

  if (result.error) lines.push("", `ERROR: ${JSON.stringify(result.error)}`);
  return lines.join("\n");
}
