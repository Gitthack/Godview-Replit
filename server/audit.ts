import { config, binanceEnv, binanceBaseUrl } from "./config";
import { getTopMovers, getAllMarkPrices, getKlines } from "./binance";
import * as fs from "fs";
import * as path from "path";

const LIVE_BASE_URL = "https://fapi.binance.com";
const TIMEOUT = 8000;

export interface PriceData {
  last: number;
  mark: number;
  index: number;
  bid: number;
  ask: number;
  fundingRate: number;
  nextFundingTime: number;
  ts: number;
}

export interface InternalPriceData {
  last: number;
  mark: number;
  index: number;
  source: string;
  ts: number;
}

export interface DiffBps {
  last: number;
  mark: number;
  index: number;
}

export interface SanityCheck {
  ok: boolean;
  flags: string[];
}

export interface AuditRow {
  symbol: string;
  internal: InternalPriceData;
  binance: PriceData;
  diffBps: DiffBps;
  sanity: SanityCheck;
}

export interface AuditResponse {
  env: "live" | "testnet";
  baseUrl: string;
  liveBaseUrl: string;
  ts: number;
  rows: AuditRow[];
  missingCount?: number;
}

export interface PriceGuardResult {
  allowed: boolean;
  reason?: string;
  internalPrice: number;
  binancePrice: number;
  diffBps: number;
}

interface AuditLogEntry {
  ts: number;
  type: string;
  symbol?: string;
  data: Record<string, unknown>;
}

let guardHitCount = 0;
let lastInternalPrices: Map<string, number> = new Map();
let lastBinancePrices: Map<string, number> = new Map();
let missingDataCount = 0;

async function fetchLive<T>(endpoint: string): Promise<T> {
  const controller = new AbortController();
  const timeout = setTimeout(() => controller.abort(), TIMEOUT);
  
  try {
    const response = await fetch(`${LIVE_BASE_URL}${endpoint}`, { 
      signal: controller.signal 
    });
    clearTimeout(timeout);
    
    if (!response.ok) {
      throw new Error(`HTTP ${response.status}: ${response.statusText}`);
    }
    
    return await response.json();
  } catch (err) {
    clearTimeout(timeout);
    throw err;
  }
}

export async function fetchBinanceLivePrices(symbols: string[]): Promise<Map<string, PriceData>> {
  const result = new Map<string, PriceData>();
  
  try {
    const [premiumIndex, bookTickers, tickers24h] = await Promise.all([
      fetchLive<Array<{
        symbol: string;
        markPrice: string;
        indexPrice: string;
        lastFundingRate: string;
        nextFundingTime: number;
      }>>("/fapi/v1/premiumIndex"),
      fetchLive<Array<{
        symbol: string;
        bidPrice: string;
        askPrice: string;
      }>>("/fapi/v1/ticker/bookTicker"),
      fetchLive<Array<{
        symbol: string;
        lastPrice: string;
      }>>("/fapi/v1/ticker/24hr"),
    ]);
    
    const premiumMap = new Map(premiumIndex.map(p => [p.symbol, p]));
    const bookMap = new Map(bookTickers.map(b => [b.symbol, b]));
    const tickerMap = new Map(tickers24h.map(t => [t.symbol, t]));
    
    const ts = Date.now();
    
    for (const symbol of symbols) {
      const premium = premiumMap.get(symbol);
      const book = bookMap.get(symbol);
      const ticker = tickerMap.get(symbol);
      
      if (premium && book && ticker) {
        result.set(symbol, {
          last: parseFloat(ticker.lastPrice),
          mark: parseFloat(premium.markPrice),
          index: parseFloat(premium.indexPrice),
          bid: parseFloat(book.bidPrice),
          ask: parseFloat(book.askPrice),
          fundingRate: parseFloat(premium.lastFundingRate),
          nextFundingTime: premium.nextFundingTime,
          ts,
        });
      }
    }
  } catch (err) {
    console.error("[AUDIT] Failed to fetch Binance LIVE prices:", err);
  }
  
  return result;
}

export async function getInternalPrices(symbols: string[]): Promise<Map<string, InternalPriceData>> {
  const result = new Map<string, InternalPriceData>();
  
  try {
    const [topMovers, markPrices] = await Promise.all([
      getTopMovers(100),
      getAllMarkPrices(),
    ]);
    
    const topMoversMap = new Map(topMovers.map(t => [t.symbol, t]));
    const ts = Date.now();
    
    for (const symbol of symbols) {
      const ticker = topMoversMap.get(symbol);
      const markPrice = markPrices.get(symbol);
      
      const lastPrice = ticker ? parseFloat(ticker.lastPrice) : 0;
      const mark = markPrice ? parseFloat(markPrice) : lastPrice;
      
      result.set(symbol, {
        last: lastPrice,
        mark: mark,
        index: mark,
        source: `config.binance.baseUrl (${binanceEnv})`,
        ts,
      });
    }
  } catch (err) {
    console.error("[AUDIT] Failed to get internal prices:", err);
  }
  
  return result;
}

function calculateDiffBps(internal: number, binance: number): number {
  if (binance === 0) return 0;
  return Math.abs((internal - binance) / binance) * 10000;
}

function checkSanity(
  symbol: string,
  internal: InternalPriceData,
  binance: PriceData,
  diffBps: DiffBps
): SanityCheck {
  const flags: string[] = [];
  
  if (diffBps.last > 30) {
    flags.push("PRICE_MISMATCH_LAST");
  }
  
  if (diffBps.mark > 20) {
    flags.push("PRICE_MISMATCH_MARK");
  }
  
  const spread = binance.ask - binance.bid;
  const midPrice = (binance.ask + binance.bid) / 2;
  const tolerance = spread * 2;
  if (internal.last > 0 && (internal.last < binance.bid - tolerance || internal.last > binance.ask + tolerance)) {
    flags.push("OUT_OF_SPREAD");
  }
  
  if (isNaN(internal.last) || internal.last === 0) {
    flags.push("INVALID_PRICE_ZERO");
  }
  
  if (isNaN(internal.mark) || internal.mark === 0) {
    flags.push("INVALID_MARK_ZERO");
  }
  
  const prevInternalPrice = lastInternalPrices.get(symbol);
  const prevBinancePrice = lastBinancePrices.get(symbol);
  
  if (prevInternalPrice && internal.last > 0 && prevBinancePrice) {
    const internalJumpPct = Math.abs((internal.last - prevInternalPrice) / prevInternalPrice) * 100;
    const binanceJumpPct = Math.abs((binance.last - prevBinancePrice) / prevBinancePrice) * 100;
    if (internalJumpPct > 5 && binanceJumpPct < 1) {
      flags.push("INVALID_JUMP");
    }
  }
  lastInternalPrices.set(symbol, internal.last);
  lastBinancePrices.set(symbol, binance.last);
  
  if (binanceEnv === "testnet") {
    flags.push("USING_TESTNET");
  }
  
  return {
    ok: flags.length === 0,
    flags,
  };
}

export async function getAuditSymbols(): Promise<string[]> {
  const topMovers = await getTopMovers(config.topLimit);
  return topMovers.map(t => t.symbol);
}

export async function auditPrices(symbols: string[]): Promise<AuditResponse> {
  const [internalPrices, binancePrices] = await Promise.all([
    getInternalPrices(symbols),
    fetchBinanceLivePrices(symbols),
  ]);
  
  const rows: AuditRow[] = [];
  
  let missingCount = 0;
  
  for (const symbol of symbols) {
    const internal = internalPrices.get(symbol);
    const binance = binancePrices.get(symbol);
    
    if (!internal || !binance) {
      missingCount++;
      continue;
    }
    
    const diffBps: DiffBps = {
      last: calculateDiffBps(internal.last, binance.last),
      mark: calculateDiffBps(internal.mark, binance.mark),
      index: calculateDiffBps(internal.index, binance.index),
    };
    
    const sanity = checkSanity(symbol, internal, binance, diffBps);
    
    rows.push({
      symbol,
      internal,
      binance,
      diffBps,
      sanity,
    });
  }
  
  missingDataCount = missingCount;
  
  return {
    env: binanceEnv,
    baseUrl: binanceBaseUrl,
    liveBaseUrl: LIVE_BASE_URL,
    ts: Date.now(),
    rows,
    missingCount,
  };
}

export async function getDiscrepancies(): Promise<AuditResponse> {
  const symbols = await getAuditSymbols();
  const audit = await auditPrices(symbols);
  
  return {
    ...audit,
    rows: audit.rows.filter(row => !row.sanity.ok),
  };
}

export function writeAuditLog(entry: AuditLogEntry): void {
  try {
    const dir = path.dirname(config.audit.logFilePath);
    if (!fs.existsSync(dir)) {
      fs.mkdirSync(dir, { recursive: true });
    }
    
    const line = JSON.stringify(entry) + "\n";
    fs.appendFileSync(config.audit.logFilePath, line);
  } catch (err) {
    console.error("[AUDIT] Failed to write log:", err);
  }
}

export async function checkPriceGuard(
  symbol: string,
  internalPrice: number,
  priceType: "mark" | "last" = "mark"
): Promise<PriceGuardResult> {
  if (!config.audit.priceGuardEnabled) {
    return { allowed: true, internalPrice, binancePrice: internalPrice, diffBps: 0 };
  }
  
  if (isNaN(internalPrice) || internalPrice <= 0) {
    const entry: AuditLogEntry = {
      ts: Date.now(),
      type: "PRICE_GUARD_INVALID",
      symbol,
      data: { internalPrice, priceType, reason: "NaN or zero price" },
    };
    writeAuditLog(entry);
    guardHitCount++;
    
    return {
      allowed: false,
      reason: "Invalid price (NaN or zero)",
      internalPrice,
      binancePrice: 0,
      diffBps: Infinity,
    };
  }
  
  try {
    const binancePrices = await fetchBinanceLivePrices([symbol]);
    const binance = binancePrices.get(symbol);
    
    if (!binance) {
      return { allowed: true, internalPrice, binancePrice: internalPrice, diffBps: 0 };
    }
    
    const binancePrice = priceType === "mark" ? binance.mark : binance.last;
    const diffBps = calculateDiffBps(internalPrice, binancePrice);
    const threshold = priceType === "mark" ? config.audit.maxMarkDiffBps : config.audit.maxLastDiffBps;
    
    if (diffBps > threshold) {
      const entry: AuditLogEntry = {
        ts: Date.now(),
        type: "PRICE_GUARD_TRIGGERED",
        symbol,
        data: {
          priceType,
          internalPrice,
          binancePrice,
          diffBps,
          threshold,
          action: "USING_BINANCE_PRICE",
        },
      };
      writeAuditLog(entry);
      guardHitCount++;
      
      console.warn(
        `[PRICE_GUARD] ${symbol}: internal ${priceType}=$${internalPrice.toFixed(6)} ` +
        `vs binance=$${binancePrice.toFixed(6)} diff=${diffBps.toFixed(1)}bps > ${threshold}bps threshold`
      );
      
      return {
        allowed: false,
        reason: `Price diff ${diffBps.toFixed(1)}bps exceeds threshold ${threshold}bps`,
        internalPrice,
        binancePrice,
        diffBps,
      };
    }
    
    return { allowed: true, internalPrice, binancePrice, diffBps };
  } catch (err) {
    console.error("[PRICE_GUARD] Failed to check price:", err);
    return { allowed: true, internalPrice, binancePrice: internalPrice, diffBps: 0 };
  }
}

export async function getGuardedPrice(
  symbol: string,
  internalPrice: number,
  priceType: "mark" | "last" = "mark"
): Promise<number> {
  const guard = await checkPriceGuard(symbol, internalPrice, priceType);
  
  if (!guard.allowed && guard.binancePrice > 0) {
    return guard.binancePrice;
  }
  
  return internalPrice;
}

export function getGuardHitCount(): number {
  return guardHitCount;
}

export function resetGuardHitCount(): void {
  guardHitCount = 0;
}

export function getMissingDataCount(): number {
  return missingDataCount;
}

export function getEnvironmentInfo(): {
  env: "live" | "testnet";
  baseUrl: string;
  liveBaseUrl: string;
  isTestnet: boolean;
  priceGuardEnabled: boolean;
  guardHitCount: number;
  missingDataCount: number;
} {
  return {
    env: binanceEnv,
    baseUrl: binanceBaseUrl,
    liveBaseUrl: LIVE_BASE_URL,
    isTestnet: binanceEnv === "testnet",
    priceGuardEnabled: config.audit.priceGuardEnabled,
    guardHitCount,
    missingDataCount,
  };
}
