import * as fs from "fs";
import * as path from "path";

const LOG_DIR = "./logs";
const LOG_FILE = path.join(LOG_DIR, "trades.jsonl");
const CURRENT_FILE = path.join(LOG_DIR, "trades_current.jsonl");

const SCHEMA_VERSION = 2;
const ENGINE_VERSION = "v2";

let runId = `run-${Date.now()}`;

export function resetRunId(): void {
  runId = `run-${Date.now()}`;
}

export interface TradeLogEntry {
  ts: number;
  run_id: string;
  schemaVersion: number;
  engineVersion: string;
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
  cashDeltaUsd: number;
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

const VALID_ACTIONS = new Set([
  "OPEN", "OPEN_S1_PEAK_REJECT", "OPEN_S2_BREAKDOWN_RETEST",
  "CLOSE_FULL", "CLOSE_PARTIAL",
  "CLOSE_TP1", "CLOSE_TP2", "CLOSE_STALL",
  "CLOSE_STOP", "CLOSE_TIME", "CLOSE_RUNNER", "CLOSE_OVERHEAT",
]);

function isCleanEntry(entry: TradeLogEntry): boolean {
  if (entry.schemaVersion >= 2) return true;
  const a = entry.actionType;
  if (a.endsWith("_BLOCKED")) return false;
  if (a.startsWith("HARNESS_")) return false;
  return VALID_ACTIONS.has(a);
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
    schemaVersion: SCHEMA_VERSION,
    engineVersion: ENGINE_VERSION,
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
    cashDeltaUsd: entry.cashDeltaUsd || 0,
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

  const logFile = fs.existsSync(CURRENT_FILE) ? CURRENT_FILE : LOG_FILE;
  if (!fs.existsSync(logFile)) return [];

  const cutoff = Date.now() - hours * 60 * 60 * 1000;
  const entries: TradeLogEntry[] = [];

  try {
    const content = fs.readFileSync(logFile, "utf-8");
    const lines = content.trim().split("\n").filter(Boolean);

    for (const line of lines) {
      try {
        const entry = JSON.parse(line) as TradeLogEntry;
        if (entry.ts >= cutoff && isCleanEntry(entry)) {
          entries.push(entry);
        }
      } catch {}
    }
  } catch {}

  return entries;
}

export function readAllCleanLogs(): TradeLogEntry[] {
  ensureLogDir();

  const logFile = fs.existsSync(CURRENT_FILE) ? CURRENT_FILE : LOG_FILE;
  if (!fs.existsSync(logFile)) return [];

  const entries: TradeLogEntry[] = [];

  try {
    const content = fs.readFileSync(logFile, "utf-8");
    const lines = content.trim().split("\n").filter(Boolean);

    for (const line of lines) {
      try {
        const entry = JSON.parse(line) as TradeLogEntry;
        if (isCleanEntry(entry)) {
          entries.push(entry);
        }
      } catch {}
    }
  } catch {}

  return entries;
}
