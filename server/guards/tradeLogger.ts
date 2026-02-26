import * as fs from "fs";
import * as path from "path";

const LOG_DIR = "./logs";
const LOG_FILE = path.join(LOG_DIR, "trades.jsonl");

let runId = `run-${Date.now()}`;

export function resetRunId(): void {
  runId = `run-${Date.now()}`;
}

export interface TradeLogEntry {
  ts: number;
  run_id: string;
  symbol: string;
  side: "LONG" | "SHORT";
  positionId: string;
  actionType: string;
  qty: number;
  notional: number;
  partialNotionalUsd: number;
  entryPrice: number;
  entryMark: number;
  price: number;
  mark: number;
  tpMovePct: number;
  expectedProfitUsd: number;
  estimatedCostUsd: number;
  fee: number;
  slippagePct: number;
  realizedPnl: number | null;
  unrealizedPnl: number;
  reason: string;
  mode: string;
  indicators: {
    ema10: number;
    ema20: number;
    rsi: number;
    dist20: number;
  };
  guardrail: {
    allowed: boolean;
    blockedBy: string | null;
    costEstimate: number | null;
    expectedProfit: number | null;
  };
  account: string;
}

function ensureLogDir(): void {
  if (!fs.existsSync(LOG_DIR)) {
    fs.mkdirSync(LOG_DIR, { recursive: true });
  }
}

export function logTradeEvent(entry: Partial<TradeLogEntry> & { symbol: string; actionType: string; account: string }): void {
  ensureLogDir();

  const full: TradeLogEntry = {
    ts: Date.now(),
    run_id: runId,
    symbol: entry.symbol,
    side: entry.side || "LONG",
    positionId: entry.positionId || "",
    actionType: entry.actionType,
    qty: entry.qty || 0,
    notional: entry.notional || 0,
    partialNotionalUsd: entry.partialNotionalUsd || entry.notional || 0,
    entryPrice: entry.entryPrice || 0,
    entryMark: entry.entryMark || entry.entryPrice || 0,
    price: entry.price || 0,
    mark: entry.mark || 0,
    tpMovePct: entry.tpMovePct || 0,
    expectedProfitUsd: entry.expectedProfitUsd || 0,
    estimatedCostUsd: entry.estimatedCostUsd || 0,
    fee: entry.fee || 0,
    slippagePct: entry.slippagePct || 0,
    realizedPnl: entry.realizedPnl ?? null,
    unrealizedPnl: entry.unrealizedPnl || 0,
    reason: entry.reason || "",
    mode: entry.mode || "",
    indicators: entry.indicators || { ema10: 0, ema20: 0, rsi: 0, dist20: 0 },
    guardrail: entry.guardrail || { allowed: true, blockedBy: null, costEstimate: null, expectedProfit: null },
    account: entry.account,
  };

  try {
    fs.appendFileSync(LOG_FILE, JSON.stringify(full) + "\n");
  } catch (err) {
    console.error("[TRADE_LOG] Failed to write:", err);
  }
}

export function readRecentLogs(hours: number = 24): TradeLogEntry[] {
  ensureLogDir();
  if (!fs.existsSync(LOG_FILE)) return [];

  const cutoff = Date.now() - hours * 60 * 60 * 1000;
  const entries: TradeLogEntry[] = [];

  try {
    const content = fs.readFileSync(LOG_FILE, "utf-8");
    const lines = content.trim().split("\n").filter(Boolean);

    for (const line of lines) {
      try {
        const entry = JSON.parse(line) as TradeLogEntry;
        if (entry.ts >= cutoff) {
          entries.push(entry);
        }
      } catch {}
    }
  } catch {}

  return entries;
}
