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

// ========== COMPREHENSIVE AUDIT ==========

export interface PriceCheckResult {
  symbol: string;
  futures: {
    markPrice: number;
    lastPrice: number;
    indexPrice: number;
    timeMs: number;
    latencyMs: number;
  };
  kline: {
    lastClose: number;
    lastCloseTimeMs: number;
    barsReturned: number;
    interval: string;
    latencyMs: number;
  };
  diff: {
    last_vs_mark_pct: number;
    last_vs_kline_pct: number;
    mark_vs_kline_pct: number;
  };
  funding: {
    fundingRate: number;
    nextFundingTimeMs: number;
  };
  contract: {
    contractType: string;
    pair: string;
    marginAsset: string;
    status: string;
  };
  warnings: string[];
}

export interface ComprehensiveAuditResponse {
  meta: {
    appVersion: string;
    env: string;
    binanceBaseUrl: string;
    interval: string;
    serverTimeMs: number;
  };
  markets: string;
  topSymbols: Array<{
    symbol: string;
    rank: number;
    change24hPct: number;
  }>;
  priceCheck: PriceCheckResult[];
  cacheStats: {
    topCacheHit: boolean;
    klineCacheHit: boolean;
    markCacheHit: boolean;
    ttlMs: {
      top: number;
      kline: number;
      mark: number;
    };
  };
  rateLimitStats: {
    requestsLast60s: number;
    retryCount429: number;
    retryCountOther: number;
  };
  paperSanity: Array<{
    id: number;
    symbol: string;
    side: string;
    entryPrice: number;
    entryPriceSource: string;
    exitPrice: number | null;
    exitPriceSource: string | null;
    qty: number;
    pnl: number;
    fees: number;
    fundingAccrued: number;
    openedAt: number;
    closedAt: number | null;
  }>;
}

// Rate limit tracking
let requestCount60s = 0;
let retry429Count = 0;
let retryOtherCount = 0;
let requestCountResetTime = Date.now();

function trackRequest(is429: boolean = false, isOther: boolean = false): void {
  const now = Date.now();
  if (now - requestCountResetTime > 60000) {
    requestCount60s = 0;
    retry429Count = 0;
    retryOtherCount = 0;
    requestCountResetTime = now;
  }
  requestCount60s++;
  if (is429) retry429Count++;
  if (isOther) retryOtherCount++;
}

async function fetchWithTimeout<T>(url: string, timeoutMs: number = TIMEOUT): Promise<{ data: T; latencyMs: number }> {
  const controller = new AbortController();
  const timeout = setTimeout(() => controller.abort(), timeoutMs);
  const start = Date.now();
  
  try {
    const response = await fetch(url, { signal: controller.signal });
    clearTimeout(timeout);
    trackRequest(response.status === 429, response.status >= 500);
    
    if (!response.ok) {
      throw new Error(`HTTP ${response.status}: ${response.statusText}`);
    }
    
    const data = await response.json() as T;
    return { data, latencyMs: Date.now() - start };
  } catch (err) {
    clearTimeout(timeout);
    throw err;
  }
}

async function fetchExchangeInfo(): Promise<Map<string, { contractType: string; pair: string; marginAsset: string; status: string }>> {
  const result = new Map();
  try {
    const { data } = await fetchWithTimeout<{
      symbols: Array<{
        symbol: string;
        contractType: string;
        pair: string;
        marginAsset: string;
        status: string;
      }>;
    }>(`${binanceBaseUrl}/fapi/v1/exchangeInfo`);
    
    for (const s of data.symbols) {
      result.set(s.symbol, {
        contractType: s.contractType,
        pair: s.pair,
        marginAsset: s.marginAsset,
        status: s.status,
      });
    }
  } catch (err) {
    console.error("[AUDIT] Failed to fetch exchangeInfo:", err);
  }
  return result;
}

async function fetchPremiumIndexBatch(symbols: string[]): Promise<Map<string, {
  markPrice: number;
  lastPrice: number;
  indexPrice: number;
  fundingRate: number;
  nextFundingTime: number;
  latencyMs: number;
}>> {
  const result = new Map();
  
  try {
    const { data, latencyMs } = await fetchWithTimeout<Array<{
      symbol: string;
      markPrice: string;
      indexPrice: string;
      lastFundingRate: string;
      nextFundingTime: number;
    }>>(`${binanceBaseUrl}/fapi/v1/premiumIndex`);
    
    const { data: tickerData } = await fetchWithTimeout<Array<{
      symbol: string;
      lastPrice: string;
    }>>(`${binanceBaseUrl}/fapi/v1/ticker/24hr`);
    
    const tickerMap = new Map(tickerData.map(t => [t.symbol, parseFloat(t.lastPrice)]));
    
    for (const item of data) {
      if (symbols.includes(item.symbol)) {
        result.set(item.symbol, {
          markPrice: parseFloat(item.markPrice),
          lastPrice: tickerMap.get(item.symbol) || 0,
          indexPrice: parseFloat(item.indexPrice),
          fundingRate: parseFloat(item.lastFundingRate),
          nextFundingTime: item.nextFundingTime,
          latencyMs,
        });
      }
    }
  } catch (err) {
    console.error("[AUDIT] Failed to fetch premiumIndex:", err);
  }
  
  return result;
}

async function fetchKlineForSymbol(symbol: string): Promise<{
  lastClose: number;
  lastCloseTimeMs: number;
  barsReturned: number;
  latencyMs: number;
} | null> {
  try {
    const { data, latencyMs } = await fetchWithTimeout<Array<[
      number, string, string, string, string, string, number, string, number, string, string, string
    ]>>(`${binanceBaseUrl}/fapi/v1/klines?symbol=${symbol}&interval=30m&limit=200`);
    
    if (data.length === 0) return null;
    
    const lastBar = data[data.length - 1];
    return {
      lastClose: parseFloat(lastBar[4]),
      lastCloseTimeMs: lastBar[6],
      barsReturned: data.length,
      latencyMs,
    };
  } catch (err) {
    console.error(`[AUDIT] Failed to fetch klines for ${symbol}:`, err);
    return null;
  }
}

export async function performComprehensiveAudit(
  paperTrades: Array<{
    id: number;
    symbol: string;
    side: string;
    entryPrice: number;
    exitPrice: number | null;
    qty: number;
    pnl: number;
    fee: number;
    fundingPaid?: number;
    openedAt: number;
    closedAt: number | null;
  }>
): Promise<ComprehensiveAuditResponse> {
  const serverTimeMs = Date.now();
  
  // Get top movers
  const topMovers = await getTopMovers(10);
  const topSymbols = topMovers.map((t, i) => ({
    symbol: t.symbol,
    rank: i + 1,
    change24hPct: parseFloat(t.priceChangePercent),
  }));
  
  const symbols = topSymbols.map(s => s.symbol);
  
  // Fetch exchange info for contract details
  const exchangeInfo = await fetchExchangeInfo();
  
  // Fetch premium index (mark, index, funding) in batch
  const premiumData = await fetchPremiumIndexBatch(symbols);
  
  // Fetch klines with rate limiting (max 5 rps)
  const priceCheck: PriceCheckResult[] = [];
  
  for (let i = 0; i < symbols.length; i += 5) {
    const batch = symbols.slice(i, i + 5);
    const klineResults = await Promise.all(batch.map(s => fetchKlineForSymbol(s)));
    
    for (let j = 0; j < batch.length; j++) {
      const symbol = batch[j];
      const premium = premiumData.get(symbol);
      const kline = klineResults[j];
      const contract = exchangeInfo.get(symbol);
      
      const warnings: string[] = [];
      
      // Check if symbol is PERPETUAL
      if (!contract || contract.contractType !== "PERPETUAL") {
        warnings.push("not_perp");
      }
      
      const lastPrice = premium?.lastPrice || 0;
      const markPrice = premium?.markPrice || 0;
      const klineClose = kline?.lastClose || 0;
      
      // Calculate diffs
      const last_vs_mark_pct = markPrice > 0 ? Math.abs((lastPrice - markPrice) / markPrice) * 100 : 0;
      const last_vs_kline_pct = klineClose > 0 ? Math.abs((lastPrice - klineClose) / klineClose) * 100 : 0;
      const mark_vs_kline_pct = klineClose > 0 ? Math.abs((markPrice - klineClose) / klineClose) * 100 : 0;
      
      // Warnings
      if (last_vs_mark_pct > 0.8) {
        warnings.push(`last_vs_mark_high: ${last_vs_mark_pct.toFixed(2)}%`);
      }
      if (last_vs_kline_pct > 1.2) {
        warnings.push(`last_vs_kline_high: ${last_vs_kline_pct.toFixed(2)}%`);
      }
      
      // Check kline staleness
      if (kline && serverTimeMs - kline.lastCloseTimeMs > 35 * 60 * 1000) {
        warnings.push("kline_stale");
      }
      
      priceCheck.push({
        symbol,
        futures: {
          markPrice,
          lastPrice,
          indexPrice: premium?.indexPrice || 0,
          timeMs: serverTimeMs,
          latencyMs: premium?.latencyMs || 0,
        },
        kline: {
          lastClose: klineClose,
          lastCloseTimeMs: kline?.lastCloseTimeMs || 0,
          barsReturned: kline?.barsReturned || 0,
          interval: "30m",
          latencyMs: kline?.latencyMs || 0,
        },
        diff: {
          last_vs_mark_pct,
          last_vs_kline_pct,
          mark_vs_kline_pct,
        },
        funding: {
          fundingRate: premium?.fundingRate || 0,
          nextFundingTimeMs: premium?.nextFundingTime || 0,
        },
        contract: {
          contractType: contract?.contractType || "UNKNOWN",
          pair: contract?.pair || "",
          marginAsset: contract?.marginAsset || "",
          status: contract?.status || "UNKNOWN",
        },
        warnings,
      });
    }
    
    // Rate limit pause between batches
    if (i + 5 < symbols.length) {
      await new Promise(r => setTimeout(r, 200));
    }
  }
  
  // Paper sanity - take last 20 trades
  const paperSanity = paperTrades.slice(-20).map(t => ({
    id: t.id,
    symbol: t.symbol,
    side: t.side,
    entryPrice: t.entryPrice,
    entryPriceSource: "internal_cache",
    exitPrice: t.exitPrice,
    exitPriceSource: t.exitPrice ? "mark_price" : null,
    qty: t.qty,
    pnl: t.pnl,
    fees: t.fee,
    fundingAccrued: t.fundingPaid || 0,
    openedAt: t.openedAt,
    closedAt: t.closedAt,
  }));
  
  return {
    meta: {
      appVersion: "1.0.0",
      env: process.env.NODE_ENV || "development",
      binanceBaseUrl,
      interval: "30m",
      serverTimeMs,
    },
    markets: "USDT-M Futures (fapi)",
    topSymbols,
    priceCheck,
    cacheStats: {
      topCacheHit: false,
      klineCacheHit: false,
      markCacheHit: false,
      ttlMs: {
        top: config.cacheTTLTopMs,
        kline: config.cacheTTLKlineMs,
        mark: config.cacheTTLMarkPriceMs,
      },
    },
    rateLimitStats: {
      requestsLast60s: requestCount60s,
      retryCount429: retry429Count,
      retryCountOther: retryOtherCount,
    },
    paperSanity,
  };
}
