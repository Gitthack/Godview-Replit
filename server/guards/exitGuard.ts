import * as fs from "fs";
import * as path from "path";

const LOG_DIR = "./logs";
const DEDUP_FILE = path.join(LOG_DIR, "dedup_store.json");
const BLACKLIST_FILE = path.join(LOG_DIR, "blacklist.json");

const DEDUP_TTL_MS = 5000;
const BLACKLIST_ENTRY_SLIPPAGE_MS = 48 * 60 * 60 * 1000;
const BLACKLIST_EXIT_SLIPPAGE_MS = 48 * 60 * 60 * 1000;
const BLACKLIST_DUP_CLOSE_MS = 24 * 60 * 60 * 1000;
const COOLDOWN_LOSS_MS = 30 * 60 * 1000;
const MAX_ENTRY_SLIPPAGE_PCT = 0.30;
const MAX_EXIT_SLIPPAGE_PCT = 0.50;
export const MIN_TP1_MOVE_PCT = 0.6;
const COST_MULTIPLIER = 3;
const MIN_CLOSE_NOTIONAL = 5;
const DEFAULT_FEE_RATE = 0.0008;
const DEFAULT_SLIP_RATE = 0.002;

interface DedupEntry {
  clientOrderId: string;
  positionId: string;
  action: string;
  ts: number;
}

interface BlacklistEntry {
  symbol: string;
  reason: string;
  expiresAt: number;
  createdAt: number;
}

interface CooldownEntry {
  symbol: string;
  expiresAt: number;
}

let dedupStore: Map<string, DedupEntry> = new Map();
let blacklist: Map<string, BlacklistEntry> = new Map();
let cooldowns: Map<string, CooldownEntry> = new Map();

function ensureLogDir(): void {
  if (!fs.existsSync(LOG_DIR)) {
    fs.mkdirSync(LOG_DIR, { recursive: true });
  }
}

function loadBlacklist(): void {
  ensureLogDir();
  try {
    if (fs.existsSync(BLACKLIST_FILE)) {
      const data = JSON.parse(fs.readFileSync(BLACKLIST_FILE, "utf-8"));
      const now = Date.now();
      for (const entry of data) {
        if (entry.expiresAt > now) {
          blacklist.set(entry.symbol, entry);
        }
      }
    }
  } catch {}
}

function saveBlacklist(): void {
  ensureLogDir();
  try {
    const entries = Array.from(blacklist.values()).filter(e => e.expiresAt > Date.now());
    fs.writeFileSync(BLACKLIST_FILE, JSON.stringify(entries, null, 2));
  } catch (err) {
    console.error("[GUARD] Failed to save blacklist:", err);
  }
}

function loadDedup(): void {
  ensureLogDir();
  try {
    if (fs.existsSync(DEDUP_FILE)) {
      const data = JSON.parse(fs.readFileSync(DEDUP_FILE, "utf-8"));
      const now = Date.now();
      for (const entry of data) {
        if (now - entry.ts < DEDUP_TTL_MS) {
          dedupStore.set(entry.clientOrderId, entry);
        }
      }
    }
  } catch {}
}

function saveDedup(): void {
  ensureLogDir();
  try {
    const now = Date.now();
    const entries = Array.from(dedupStore.values()).filter(e => now - e.ts < DEDUP_TTL_MS);
    fs.writeFileSync(DEDUP_FILE, JSON.stringify(entries, null, 2));
  } catch {}
}

function cleanupDedup(): void {
  const now = Date.now();
  for (const [key, entry] of dedupStore.entries()) {
    if (now - entry.ts >= DEDUP_TTL_MS) {
      dedupStore.delete(key);
    }
  }
}

function makeExitClientOrderId(positionId: string): string {
  const bucket = Math.floor(Date.now() / DEDUP_TTL_MS);
  return `${positionId}:EXIT:${bucket}`;
}

loadBlacklist();
loadDedup();

export interface OpenContext {
  symbol: string;
  entryPrice: number;
  slippagePct?: number;
}

export interface CloseContext {
  symbol: string;
  positionId: string;
  action: string;
  tpLevel: string;
  entryPrice: number;
  exitPrice: number;
  qty: number;
  feeRate: number;
  slippagePct?: number;
  side: "LONG" | "SHORT";
}

export function canOpen(symbol: string, context: OpenContext): { allowed: boolean; reason: string } {
  cleanupDedup();

  const bl = blacklist.get(symbol);
  if (bl && bl.expiresAt > Date.now()) {
    return { allowed: false, reason: `Blacklisted: ${bl.reason} (expires ${new Date(bl.expiresAt).toISOString()})` };
  }

  const cd = cooldowns.get(symbol);
  if (cd && cd.expiresAt > Date.now()) {
    return { allowed: false, reason: `Cooldown after loss (expires ${new Date(cd.expiresAt).toISOString()})` };
  }

  return { allowed: true, reason: "OK" };
}

export interface CloseResult {
  allowed: boolean;
  reason: string;
  tpMovePct: number;
  estimatedCostUsd: number;
  expectedProfitUsd: number;
}

export function computeTpMovePct(entryPrice: number, exitPrice: number, side: "LONG" | "SHORT"): number {
  if (entryPrice <= 0) return 0;
  if (side === "LONG") {
    return ((exitPrice - entryPrice) / entryPrice) * 100;
  } else {
    return ((entryPrice - exitPrice) / entryPrice) * 100;
  }
}

export function tryClose(positionId: string, symbol: string, actionType: string, context: CloseContext): CloseResult {
  cleanupDedup();

  const notional = context.qty * context.exitPrice;
  const feeRate = context.feeRate || DEFAULT_FEE_RATE;
  const slipRate = DEFAULT_SLIP_RATE;
  const estimatedCostUsd = notional * (feeRate * 2 + slipRate * 2);

  const tpMovePct = computeTpMovePct(context.entryPrice, context.exitPrice, context.side);
  const expectedProfitUsd = notional * (tpMovePct / 100);

  const base = { tpMovePct, estimatedCostUsd, expectedProfitUsd };

  const clientOrderId = makeExitClientOrderId(positionId);

  if (dedupStore.has(clientOrderId)) {
    return { ...base, allowed: false, reason: `Dedup EXIT blocked: ${clientOrderId}` };
  }

  for (const entry of dedupStore.values()) {
    if (entry.positionId === positionId && entry.action === "EXIT" && Date.now() - entry.ts < DEDUP_TTL_MS) {
      return { ...base, allowed: false, reason: `In-flight EXIT blocked for position ${positionId}` };
    }
  }

  if (notional < MIN_CLOSE_NOTIONAL) {
    return { ...base, allowed: false, reason: `Close notional $${notional.toFixed(2)} below minimum $${MIN_CLOSE_NOTIONAL}` };
  }

  if (expectedProfitUsd > 0 && expectedProfitUsd < COST_MULTIPLIER * estimatedCostUsd) {
    if (actionType.includes("TP1") || actionType.includes("TP2") || actionType.includes("STALL")) {
      return {
        ...base,
        allowed: false,
        reason: `Cost gate: profit $${expectedProfitUsd.toFixed(4)} < ${COST_MULTIPLIER}x cost $${estimatedCostUsd.toFixed(4)}`
      };
    }
  }

  dedupStore.set(clientOrderId, {
    clientOrderId,
    positionId,
    action: "EXIT",
    ts: Date.now(),
  });
  saveDedup();

  return { ...base, allowed: true, reason: "OK" };
}

export const canClose = tryClose;

export function recordOpenResult(symbol: string, slippagePct: number): void {
  const absSlip = Math.abs(slippagePct);
  if (absSlip > MAX_ENTRY_SLIPPAGE_PCT) {
    blacklist.set(symbol, {
      symbol,
      reason: `Entry slippage ${absSlip.toFixed(3)}% > ${MAX_ENTRY_SLIPPAGE_PCT}%`,
      expiresAt: Date.now() + BLACKLIST_ENTRY_SLIPPAGE_MS,
      createdAt: Date.now(),
    });
    saveBlacklist();
    console.warn(`[GUARD] Blacklisted ${symbol}: entry slippage ${absSlip.toFixed(3)}%`);
  }
}

export function recordCloseResult(symbol: string, positionId: string, actionType: string, pnl: number, slippagePct: number): void {
  const absSlip = Math.abs(slippagePct);
  if (absSlip > MAX_EXIT_SLIPPAGE_PCT) {
    blacklist.set(symbol, {
      symbol,
      reason: `Exit slippage ${absSlip.toFixed(3)}% > ${MAX_EXIT_SLIPPAGE_PCT}%`,
      expiresAt: Date.now() + BLACKLIST_EXIT_SLIPPAGE_MS,
      createdAt: Date.now(),
    });
    saveBlacklist();
    console.warn(`[GUARD] Blacklisted ${symbol}: exit slippage ${absSlip.toFixed(3)}%`);
  }

  if (pnl < 0) {
    cooldowns.set(symbol, {
      symbol,
      expiresAt: Date.now() + COOLDOWN_LOSS_MS,
    });
  }
}

export function recordDuplicateClose(symbol: string): void {
  blacklist.set(symbol, {
    symbol,
    reason: "Duplicate close detected",
    expiresAt: Date.now() + BLACKLIST_DUP_CLOSE_MS,
    createdAt: Date.now(),
  });
  saveBlacklist();
  console.warn(`[GUARD] Blacklisted ${symbol}: duplicate close detected`);
}

export function isBlacklisted(symbol: string): boolean {
  const entry = blacklist.get(symbol);
  if (!entry) return false;
  if (entry.expiresAt <= Date.now()) {
    blacklist.delete(symbol);
    return false;
  }
  return true;
}

export function getBlacklistInfo(): { symbol: string; reason: string; expiresAt: number }[] {
  const now = Date.now();
  return Array.from(blacklist.values())
    .filter(e => e.expiresAt > now)
    .map(({ symbol, reason, expiresAt }) => ({ symbol, reason, expiresAt }));
}

export function getCooldownInfo(): { symbol: string; expiresAt: number }[] {
  const now = Date.now();
  return Array.from(cooldowns.values())
    .filter(e => e.expiresAt > now);
}
