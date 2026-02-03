import { config, binanceEnv, binanceBaseUrl } from "./config";
import { getTopMovers } from "./binance";
import * as fs from "fs";
import * as path from "path";

const TIMEOUT = 8000;
const MAX_RETRIES = 2;
const SNAPSHOT_PATH = "./data/audit_snapshot.json";
const MAX_RPS = 5;

// Simple rate limiter (token bucket)
class RateLimiter {
  private tokens: number;
  private lastRefill: number;
  private readonly maxTokens: number;
  private readonly refillRate: number;

  constructor(maxTokens: number, refillPerSecond: number) {
    this.maxTokens = maxTokens;
    this.tokens = maxTokens;
    this.refillRate = refillPerSecond;
    this.lastRefill = Date.now();
  }

  async acquire(): Promise<void> {
    this.refill();
    while (this.tokens < 1) {
      await new Promise(r => setTimeout(r, 50));
      this.refill();
    }
    this.tokens--;
  }

  private refill(): void {
    const now = Date.now();
    const elapsed = (now - this.lastRefill) / 1000;
    this.tokens = Math.min(this.maxTokens, this.tokens + elapsed * this.refillRate);
    this.lastRefill = now;
  }
}

const rateLimiter = new RateLimiter(MAX_RPS, MAX_RPS);

export interface AuditSymbolResult {
  symbol: string;
  contract: {
    contractType: string;
    pair: string;
    marginAsset: string;
    status: string;
  };
  futures: {
    markPrice: number;
    lastPrice: number;
    indexPrice: number;
    timeMs: number;
  };
  kline: {
    lastClose: number;
    lastCloseTimeMs: number;
    barsReturned: number;
    interval: string;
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
  latencyMs: {
    premiumIndex: number;
    ticker24h: number;
    klines: number;
    total: number;
  };
  warnings: string[];
}

export interface AuditSnapshot {
  meta: {
    appVersion: string;
    env: string;
    binanceBaseUrl: string;
    market: string;
    interval: string;
    serverTimeMs: number;
  };
  lastUpdatedMs: number;
  status: "ready" | "running" | "error";
  topSymbols: Array<{
    symbol: string;
    rank: number;
    change24hPct: number;
  }>;
  priceCheck: AuditSymbolResult[];
  warningsSummary: {
    total: number;
    byType: Record<string, number>;
  };
  paperSanity: Array<{
    id: number;
    symbol: string;
    side: string;
    entryPrice: number;
    exitPrice: number | null;
    qty: number;
    pnl: number;
    fees: number;
  }>;
}

export interface AuditJob {
  jobId: string;
  startedAtMs: number;
  completedAtMs: number | null;
  status: "running" | "completed" | "error";
  progress: number;
  logs: string[];
  top: number;
  klineLimit: number;
}

let cachedSnapshot: AuditSnapshot | null = null;
let currentJob: AuditJob | null = null;
let exchangeInfoCache: Map<string, { contractType: string; pair: string; marginAsset: string; status: string }> | null = null;
let exchangeInfoCacheTime = 0;
const EXCHANGE_INFO_TTL = 30 * 60 * 1000;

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

function addLog(message: string): void {
  if (currentJob) {
    const timestamp = new Date().toISOString().slice(11, 19);
    currentJob.logs.push(`[${timestamp}] ${message}`);
    if (currentJob.logs.length > 100) {
      currentJob.logs = currentJob.logs.slice(-100);
    }
  }
  console.log(`[AUDIT] ${message}`);
}

async function fetchWithRetry<T>(url: string, retries = MAX_RETRIES): Promise<{ data: T; latencyMs: number }> {
  await rateLimiter.acquire();
  
  const controller = new AbortController();
  const timeout = setTimeout(() => controller.abort(), TIMEOUT);
  const start = Date.now();

  try {
    const response = await fetch(url, { signal: controller.signal });
    clearTimeout(timeout);
    
    const is429 = response.status === 429;
    const isServerError = response.status >= 500;
    trackRequest(is429, isServerError);

    if (is429 || isServerError) {
      if (retries > 0) {
        const delay = is429 ? 1000 : 500;
        await new Promise(r => setTimeout(r, delay));
        return fetchWithRetry(url, retries - 1);
      }
      throw new Error(`HTTP ${response.status} after retries`);
    }

    if (!response.ok) {
      throw new Error(`HTTP ${response.status}: ${response.statusText}`);
    }

    const data = await response.json() as T;
    return { data, latencyMs: Date.now() - start };
  } catch (err) {
    clearTimeout(timeout);
    if (retries > 0) {
      await new Promise(r => setTimeout(r, 500));
      return fetchWithRetry(url, retries - 1);
    }
    throw err;
  }
}

async function getExchangeInfo(): Promise<Map<string, { contractType: string; pair: string; marginAsset: string; status: string }>> {
  const now = Date.now();
  if (exchangeInfoCache && now - exchangeInfoCacheTime < EXCHANGE_INFO_TTL) {
    addLog("Using cached exchangeInfo");
    return exchangeInfoCache;
  }

  addLog("Fetching exchangeInfo...");
  try {
    const { data } = await fetchWithRetry<{
      symbols: Array<{
        symbol: string;
        contractType: string;
        pair: string;
        marginAsset: string;
        status: string;
      }>;
    }>(`${binanceBaseUrl}/fapi/v1/exchangeInfo`);

    exchangeInfoCache = new Map();
    for (const s of data.symbols) {
      exchangeInfoCache.set(s.symbol, {
        contractType: s.contractType,
        pair: s.pair,
        marginAsset: s.marginAsset,
        status: s.status,
      });
    }
    exchangeInfoCacheTime = now;
    addLog(`Loaded ${exchangeInfoCache.size} symbols from exchangeInfo`);
    return exchangeInfoCache;
  } catch (err) {
    addLog(`ERROR fetching exchangeInfo: ${err}`);
    return exchangeInfoCache || new Map();
  }
}

async function fetchSymbolData(
  symbol: string,
  exchangeInfo: Map<string, { contractType: string; pair: string; marginAsset: string; status: string }>,
  klineLimit: number
): Promise<AuditSymbolResult> {
  const start = Date.now();
  const warnings: string[] = [];
  const contract = exchangeInfo.get(symbol);

  if (!contract) {
    warnings.push("not_perp");
  } else if (contract.contractType !== "PERPETUAL") {
    warnings.push("not_perp");
  }
  if (contract && contract.status !== "TRADING") {
    warnings.push("not_trading");
  }

  let markPrice = 0, lastPrice = 0, indexPrice = 0, fundingRate = 0, nextFundingTime = 0;
  let premiumLatency = 0, tickerLatency = 0;

  try {
    const { data, latencyMs } = await fetchWithRetry<Array<{
      symbol: string;
      markPrice: string;
      indexPrice: string;
      lastFundingRate: string;
      nextFundingTime: number;
    }>>(`${binanceBaseUrl}/fapi/v1/premiumIndex?symbol=${symbol}`);
    premiumLatency = latencyMs;
    if (data.length > 0) {
      markPrice = parseFloat(data[0].markPrice);
      indexPrice = parseFloat(data[0].indexPrice);
      fundingRate = parseFloat(data[0].lastFundingRate);
      nextFundingTime = data[0].nextFundingTime;
    }
  } catch (err) {
    addLog(`ERROR fetching premiumIndex for ${symbol}: ${err}`);
  }

  try {
    const { data, latencyMs } = await fetchWithRetry<{
      lastPrice: string;
    }>(`${binanceBaseUrl}/fapi/v1/ticker/24hr?symbol=${symbol}`);
    tickerLatency = latencyMs;
    lastPrice = parseFloat(data.lastPrice);
  } catch (err) {
    addLog(`ERROR fetching ticker for ${symbol}: ${err}`);
  }

  let klineClose = 0, klineCloseTime = 0, barsReturned = 0, klineLatency = 0;
  try {
    const { data, latencyMs } = await fetchWithRetry<Array<[
      number, string, string, string, string, string, number, string, number, string, string, string
    ]>>(`${binanceBaseUrl}/fapi/v1/klines?symbol=${symbol}&interval=30m&limit=${klineLimit}`);
    klineLatency = latencyMs;
    barsReturned = data.length;
    if (data.length > 0) {
      const lastBar = data[data.length - 1];
      klineClose = parseFloat(lastBar[4]);
      klineCloseTime = lastBar[6];
    }
  } catch (err) {
    addLog(`ERROR fetching klines for ${symbol}: ${err}`);
  }

  const now = Date.now();
  
  // Add warning for missing prices
  if (markPrice === 0 && lastPrice === 0) {
    warnings.push("price_unavailable");
  } else if (markPrice === 0) {
    warnings.push("mark_price_unavailable");
  }
  if (klineClose === 0) {
    warnings.push("kline_unavailable");
  }
  
  // Calculate diffs only when valid data available (use -1 to indicate N/A)
  const last_vs_mark_pct = (markPrice > 0 && lastPrice > 0) 
    ? Math.abs((lastPrice - markPrice) / markPrice) * 100 
    : -1;
  const last_vs_kline_pct = (klineClose > 0 && lastPrice > 0) 
    ? Math.abs((lastPrice - klineClose) / klineClose) * 100 
    : -1;
  const mark_vs_kline_pct = (klineClose > 0 && markPrice > 0) 
    ? Math.abs((markPrice - klineClose) / klineClose) * 100 
    : -1;

  if (last_vs_mark_pct > 0.8 && last_vs_mark_pct >= 0) warnings.push("last_mark_diverge");
  if (last_vs_kline_pct > 1.2 && last_vs_kline_pct >= 0) warnings.push("last_kline_diverge");
  if (klineCloseTime > 0 && now - klineCloseTime > 35 * 60 * 1000) warnings.push("kline_stale");
  if (barsReturned > 0 && barsReturned < 50) warnings.push("kline_too_few");

  return {
    symbol,
    contract: contract || { contractType: "UNKNOWN", pair: "", marginAsset: "", status: "UNKNOWN" },
    futures: { markPrice, lastPrice, indexPrice, timeMs: now },
    kline: { lastClose: klineClose, lastCloseTimeMs: klineCloseTime, barsReturned, interval: "30m" },
    diff: { last_vs_mark_pct, last_vs_kline_pct, mark_vs_kline_pct },
    funding: { fundingRate, nextFundingTimeMs: nextFundingTime },
    latencyMs: { premiumIndex: premiumLatency, ticker24h: tickerLatency, klines: klineLatency, total: Date.now() - start },
    warnings,
  };
}

function saveSnapshot(snapshot: AuditSnapshot): void {
  try {
    const dir = path.dirname(SNAPSHOT_PATH);
    if (!fs.existsSync(dir)) {
      fs.mkdirSync(dir, { recursive: true });
    }
    fs.writeFileSync(SNAPSHOT_PATH, JSON.stringify(snapshot, null, 2));
    addLog(`Snapshot saved to ${SNAPSHOT_PATH}`);
  } catch (err) {
    console.error("[AUDIT] Failed to save snapshot:", err);
  }
}

function loadSnapshot(): AuditSnapshot | null {
  try {
    if (fs.existsSync(SNAPSHOT_PATH)) {
      const data = fs.readFileSync(SNAPSHOT_PATH, "utf-8");
      return JSON.parse(data) as AuditSnapshot;
    }
  } catch (err) {
    console.error("[AUDIT] Failed to load snapshot:", err);
  }
  return null;
}

export function getSnapshot(): AuditSnapshot | null {
  if (!cachedSnapshot) {
    cachedSnapshot = loadSnapshot();
  }
  return cachedSnapshot;
}

export function getCurrentJob(): AuditJob | null {
  return currentJob;
}

export function isJobRunning(): boolean {
  return currentJob !== null && currentJob.status === "running";
}

export async function runAudit(
  paperTrades: Array<{
    id: number;
    symbol: string;
    side: string;
    entryPrice: number;
    exitPrice: number | null;
    qty: number;
    pnl: number;
    fee: number;
  }>,
  top: number = 10,
  klineLimit: number = 200
): Promise<string> {
  if (isJobRunning()) {
    return currentJob!.jobId;
  }

  const jobId = `audit_${Date.now()}`;
  currentJob = {
    jobId,
    startedAtMs: Date.now(),
    completedAtMs: null,
    status: "running",
    progress: 0,
    logs: [],
    top: Math.min(top, 30),
    klineLimit: Math.min(klineLimit, 500),
  };

  addLog(`Starting audit job ${jobId} with top=${currentJob.top}, klineLimit=${currentJob.klineLimit}`);

  (async () => {
    try {
      const rawTopMovers = await getTopMovers(50);
      const topMovers = rawTopMovers.slice(0, currentJob!.top);
      const topSymbols = topMovers.map((t, i) => ({
        symbol: t.symbol,
        rank: i + 1,
        change24hPct: parseFloat(t.priceChangePercent),
      }));
      addLog(`Got ${topSymbols.length} top symbols (requested ${currentJob!.top})`);

      const exchangeInfo = await getExchangeInfo();
      currentJob!.progress = 10;

      const priceCheck: AuditSymbolResult[] = [];
      const symbols = topSymbols.map(s => s.symbol);

      for (let i = 0; i < symbols.length; i++) {
        const symbol = symbols[i];
        addLog(`Fetching ${i + 1}/${symbols.length}: ${symbol}`);
        
        try {
          const result = await fetchSymbolData(symbol, exchangeInfo, currentJob!.klineLimit);
          priceCheck.push(result);
        } catch (err) {
          addLog(`ERROR processing ${symbol}: ${err}`);
          priceCheck.push({
            symbol,
            contract: { contractType: "ERROR", pair: "", marginAsset: "", status: "ERROR" },
            futures: { markPrice: 0, lastPrice: 0, indexPrice: 0, timeMs: Date.now() },
            kline: { lastClose: 0, lastCloseTimeMs: 0, barsReturned: 0, interval: "30m" },
            diff: { last_vs_mark_pct: 0, last_vs_kline_pct: 0, mark_vs_kline_pct: 0 },
            funding: { fundingRate: 0, nextFundingTimeMs: 0 },
            latencyMs: { premiumIndex: 0, ticker24h: 0, klines: 0, total: 0 },
            warnings: ["fetch_error"],
          });
        }

        currentJob!.progress = 10 + Math.floor(((i + 1) / symbols.length) * 85);
      }

      const warningsSummary: Record<string, number> = {};
      let totalWarnings = 0;
      for (const check of priceCheck) {
        for (const w of check.warnings) {
          const key = w.includes(":") ? w.split(":")[0] : w;
          warningsSummary[key] = (warningsSummary[key] || 0) + 1;
          totalWarnings++;
        }
      }

      const snapshot: AuditSnapshot = {
        meta: {
          appVersion: "1.0.0",
          env: process.env.NODE_ENV || "development",
          binanceBaseUrl,
          market: "USDT-M Futures (fapi)",
          interval: "30m",
          serverTimeMs: Date.now(),
        },
        lastUpdatedMs: Date.now(),
        status: "ready",
        topSymbols,
        priceCheck,
        warningsSummary: { total: totalWarnings, byType: warningsSummary },
        paperSanity: paperTrades.slice(-20).map(t => ({
          id: t.id,
          symbol: t.symbol,
          side: t.side,
          entryPrice: t.entryPrice,
          exitPrice: t.exitPrice,
          qty: t.qty,
          pnl: t.pnl,
          fees: t.fee,
        })),
      };

      cachedSnapshot = snapshot;
      saveSnapshot(snapshot);
      
      currentJob!.status = "completed";
      currentJob!.completedAtMs = Date.now();
      currentJob!.progress = 100;
      addLog(`Audit completed in ${currentJob!.completedAtMs - currentJob!.startedAtMs}ms`);
    } catch (err) {
      addLog(`FATAL ERROR: ${err}`);
      currentJob!.status = "error";
      currentJob!.completedAtMs = Date.now();
    }
  })();

  return jobId;
}

export function getJobProgress(jobId: string): { progress: number; logs: string[]; status: string } | null {
  if (!currentJob || currentJob.jobId !== jobId) {
    return null;
  }
  return {
    progress: currentJob.progress,
    logs: currentJob.logs.slice(-30),
    status: currentJob.status,
  };
}

cachedSnapshot = loadSnapshot();
if (cachedSnapshot) {
  console.log(`[AUDIT] Loaded snapshot from ${SNAPSHOT_PATH}, last updated: ${new Date(cachedSnapshot.lastUpdatedMs).toISOString()}`);
}
