import { config } from "./config";
import { TTLCache } from "./cache";
import { RateLimitQueue } from "./queue";
import { readKlinesFromDisk, writeKlinesToDisk } from "./disk-cache";
import { fetchWithTokenBucket } from "./token-bucket";

const TIMEOUT = 8000;
const MAX_RETRIES = 2;

let pollingPaused = false;

export function pausePolling(): void {
  pollingPaused = true;
  console.log("[BINANCE] Polling paused for optimizer");
}

export function resumePolling(): void {
  pollingPaused = false;
  console.log("[BINANCE] Polling resumed");
}

export function isPollingPaused(): boolean {
  return pollingPaused;
}

interface ExchangeInfo {
  symbols: Array<{
    symbol: string;
    contractType: string;
    status: string;
    quoteAsset: string;
  }>;
}

interface Ticker24h {
  symbol: string;
  lastPrice: string;
  priceChangePercent: string;
  volume: string;
  quoteVolume: string;
}

interface PremiumIndex {
  symbol: string;
  markPrice: string;
}

interface OrderBookResponse {
  lastUpdateId: number;
  bids: [string, string][]; // [price, quantity][]
  asks: [string, string][]; // [price, quantity][]
}

export interface OrderBook {
  symbol: string;
  bids: { price: number; qty: number }[];
  asks: { price: number; qty: number }[];
  timestamp: number;
}

export interface SlippageResult {
  executionPrice: number;
  slippagePct: number;
  filledQty: number;
  partialFill: boolean;
}

export interface RawKline {
  openTime: number;
  open: number;
  high: number;
  low: number;
  close: number;
  volume: number;
  closeTime: number;
}

const exchangeInfoCache = new TTLCache<ExchangeInfo>(config.cacheTTLExchangeInfoMs);
const topMoversCache = new TTLCache<Ticker24h[]>(config.cacheTTLTopMs);
const klineCache = new TTLCache<RawKline[]>(config.cacheTTLKlineMs);
const markPriceCache = new TTLCache<Map<string, string>>(config.cacheTTLMarkPriceMs);
const orderBookCache = new TTLCache<OrderBook>(5000); // 5 second cache for order book

const klineQueue = new RateLimitQueue(config.klineFetchRateLimitPerSecond);
// Optimizer uses testnet which is very permissive - use 50 req/sec
const optimizerKlineQueue = new RateLimitQueue(50);

// CRITICAL: Store last known REAL prices to use when API fails
// This prevents using mock data ($10 default) which corrupts P&L
const lastKnownRealPrices = new Map<string, number>();
const lastKnownRealKlines = new Map<string, RawKline[]>();

let useFallbackData = false;
let fallbackAttempted = false;

async function fetchWithRetry<T>(url: string, retries = MAX_RETRIES): Promise<T> {
  const controller = new AbortController();
  const timeout = setTimeout(() => controller.abort(), TIMEOUT);

  try {
    const response = await fetch(url, { signal: controller.signal });
    clearTimeout(timeout);

    if (!response.ok) {
      if (response.status === 451 || response.status === 403) {
        console.log(`API geo-restricted (${response.status}), will use fallback data`);
        useFallbackData = true;
        throw new Error(`HTTP ${response.status}: Geo-restricted`);
      }
      throw new Error(`HTTP ${response.status}: ${response.statusText}`);
    }

    // Successfully fetched - reset fallback flag
    if (fallbackAttempted) {
      console.log("API accessible, using live data");
      useFallbackData = false;
      fallbackAttempted = false;
    }

    return await response.json();
  } catch (err) {
    clearTimeout(timeout);
    if (retries > 0 && !useFallbackData) {
      const delay = Math.pow(2, MAX_RETRIES - retries) * 500;
      await new Promise((r) => setTimeout(r, delay));
      return fetchWithRetry(url, retries - 1);
    }
    throw err;
  }
}

function generateMockTickers(): Ticker24h[] {
  const symbols = [
    "BTCUSDT", "ETHUSDT", "BNBUSDT", "SOLUSDT", "XRPUSDT",
    "DOGEUSDT", "ADAUSDT", "AVAXUSDT", "DOTUSDT", "MATICUSDT",
    "LINKUSDT", "LTCUSDT", "ATOMUSDT", "UNIUSDT", "NEARUSDT",
    "APTUSDT", "ARBUSDT", "OPUSDT", "SUIUSDT", "SEIUSDT",
    "INJUSDT", "TIAUSDT", "JUPUSDT", "WIFUSDT", "PEPEUSDT",
    "FTMUSDT", "AAVEUSDT", "MKRUSDT", "GRTUSDT", "SANDUSDT",
    "MANAUSDT", "AXSUSDT", "FILUSDT", "EGLDUSDT", "ALGOUSDT",
    "XLMUSDT", "VETUSDT", "TRXUSDT", "ETCUSDT", "ICPUSDT",
    "RNDRUSDT", "LDOUSDT", "STXUSDT", "IMXUSDT", "APEUSDT",
    "FLOWUSDT", "CFXUSDT", "GALAUSDT", "THETAUSDT", "AGIXUSDT"
  ];

  const basePrices: Record<string, number> = {
    BTCUSDT: 67000, ETHUSDT: 3500, BNBUSDT: 580, SOLUSDT: 145, XRPUSDT: 0.52,
    DOGEUSDT: 0.12, ADAUSDT: 0.45, AVAXUSDT: 35, DOTUSDT: 7, MATICUSDT: 0.85,
    LINKUSDT: 14, LTCUSDT: 85, ATOMUSDT: 9, UNIUSDT: 7.5, NEARUSDT: 5.5,
    APTUSDT: 8.5, ARBUSDT: 1.1, OPUSDT: 2.5, SUIUSDT: 1.2, SEIUSDT: 0.5,
    INJUSDT: 25, TIAUSDT: 12, JUPUSDT: 0.9, WIFUSDT: 2.5, PEPEUSDT: 0.000012,
    FTMUSDT: 0.7, AAVEUSDT: 120, MKRUSDT: 2800, GRTUSDT: 0.25, SANDUSDT: 0.45,
    MANAUSDT: 0.4, AXSUSDT: 7, FILUSDT: 5.5, EGLDUSDT: 45, ALGOUSDT: 0.18,
    XLMUSDT: 0.11, VETUSDT: 0.035, TRXUSDT: 0.12, ETCUSDT: 28, ICPUSDT: 12,
    RNDRUSDT: 8, LDOUSDT: 2.2, STXUSDT: 2, IMXUSDT: 2.1, APEUSDT: 1.2,
    FLOWUSDT: 0.85, CFXUSDT: 0.18, GALAUSDT: 0.04, THETAUSDT: 2, AGIXUSDT: 0.8
  };

  return symbols.map((symbol) => {
    // CRITICAL FIX: Use last known real price instead of default
    const lastRealPrice = lastKnownRealPrices.get(symbol);
    const basePrice = lastRealPrice || basePrices[symbol] || 1;
    const randomChange = (Math.random() - 0.3) * 20;
    const price = basePrice * (1 + randomChange / 100);
    
    return {
      symbol,
      lastPrice: price.toString(),
      priceChangePercent: randomChange.toFixed(2),
      volume: (Math.random() * 1000000000).toString(),
      quoteVolume: (Math.random() * 500000000).toString(),
    };
  }).sort((a, b) => parseFloat(b.priceChangePercent) - parseFloat(a.priceChangePercent));
}

function generateMockKlines(symbol: string, count = 500): RawKline[] {
  // CRITICAL FIX: Check for last known real klines first
  const lastRealKlines = lastKnownRealKlines.get(symbol);
  if (lastRealKlines && lastRealKlines.length > 0) {
    console.warn(`[BINANCE] Using last known real klines for ${symbol} (${lastRealKlines.length} bars) - API unavailable`);
    return lastRealKlines;
  }
  
  // CRITICAL FIX: Use last known real price instead of default $10
  const lastRealPrice = lastKnownRealPrices.get(symbol);
  
  const basePrices: Record<string, number> = {
    BTCUSDT: 67000, ETHUSDT: 3500, BNBUSDT: 580, SOLUSDT: 145, XRPUSDT: 0.52,
    DOGEUSDT: 0.12, ADAUSDT: 0.45, AVAXUSDT: 35, DOTUSDT: 7, MATICUSDT: 0.85,
    WLFIUSDT: 0.13, USUALUSDT: 0.5, HEIUSDT: 0.11, WALUSDT: 0.1,
  };
  
  // Priority: last known real price > known base price > log warning and use 0
  let basePrice = lastRealPrice || basePrices[symbol];
  if (!basePrice) {
    console.error(`[BINANCE] CRITICAL: No known price for ${symbol} - using 0 to prevent corrupt P&L`);
    basePrice = 0; // This will cause position updates to be skipped
  }
  const volatility = basePrice * 0.002;
  const klines: RawKline[] = [];
  
  const now = Date.now();
  const interval = 30 * 60 * 1000;
  let price = basePrice * (0.95 + Math.random() * 0.1);
  
  for (let i = count - 1; i >= 0; i--) {
    const openTime = now - i * interval;
    const closeTime = openTime + interval - 1;
    
    const change = (Math.random() - 0.48) * volatility;
    const open = price;
    const close = price + change;
    const high = Math.max(open, close) + Math.random() * volatility * 0.5;
    const low = Math.min(open, close) - Math.random() * volatility * 0.5;
    const volume = 1000 + Math.random() * 50000;
    
    klines.push({
      openTime,
      open,
      high,
      low,
      close,
      volume,
      closeTime,
    });
    
    price = close;
  }
  
  return klines;
}

export async function getExchangeInfo(): Promise<ExchangeInfo> {
  if (useFallbackData) {
    return {
      symbols: generateMockTickers().map((t) => ({
        symbol: t.symbol,
        contractType: "PERPETUAL",
        status: "TRADING",
        quoteAsset: "USDT",
      })),
    };
  }

  return exchangeInfoCache.getOrFetch("info", async () => {
    const url = `${config.binance.baseUrl}/fapi/v1/exchangeInfo`;
    return fetchWithRetry<ExchangeInfo>(url);
  });
}

export async function getPerpetualSymbols(): Promise<Set<string>> {
  const info = await getExchangeInfo();
  const perpetuals = new Set<string>();
  
  for (const s of info.symbols) {
    if (
      s.contractType === "PERPETUAL" &&
      s.status === "TRADING" &&
      s.quoteAsset === "USDT"
    ) {
      perpetuals.add(s.symbol);
    }
  }
  
  return perpetuals;
}

export async function getTopMovers(limit = config.topLimit): Promise<Ticker24h[]> {
  if (useFallbackData) {
    const cached = topMoversCache.get("top");
    if (cached) return cached.slice(0, limit);
    
    const tickers = generateMockTickers().slice(0, limit);
    topMoversCache.set("top", tickers);
    return tickers;
  }

  try {
    const { data } = await topMoversCache.getOrFetchWithStale("top", async () => {
      const url = `${config.binance.baseUrl}/fapi/v1/ticker/24hr`;
      const tickers = await fetchWithRetry<Ticker24h[]>(url);
      const perpetuals = await getPerpetualSymbols();
      
      const filtered = tickers
        .filter((t) => t.symbol.endsWith("USDT") && perpetuals.has(t.symbol))
        .sort((a, b) => parseFloat(b.priceChangePercent) - parseFloat(a.priceChangePercent))
        .slice(0, limit);
      
      // CRITICAL: Store last known REAL prices for fallback
      for (const t of filtered) {
        const price = parseFloat(t.lastPrice);
        if (price > 0) {
          lastKnownRealPrices.set(t.symbol, price);
        }
      }
      
      return filtered;
    });
    
    return data;
  } catch (err) {
    console.log("Falling back to mock data due to API restriction");
    useFallbackData = true;
    return generateMockTickers().slice(0, limit);
  }
}

export async function getKlines(symbol: string, interval = config.interval, klineLimit = 500): Promise<RawKline[]> {
  const cacheKey = `${symbol}-${interval}`;
  
  // Check cache first - return immediately if available
  const cached = klineCache.get(cacheKey);
  if (cached) return cached;
  
  if (useFallbackData) {
    const klines = generateMockKlines(symbol, klineLimit);
    klineCache.set(cacheKey, klines);
    return klines;
  }
  
  return klineQueue.add(async () => {
    try {
      // Double-check cache after queue wait
      const cachedAfterQueue = klineCache.get(cacheKey);
      if (cachedAfterQueue) return cachedAfterQueue;
      
      const url = `${config.binance.baseUrl}/fapi/v1/klines?symbol=${symbol}&interval=${interval}&limit=${klineLimit}`;
      const raw = await fetchWithRetry<Array<(string | number)[]>>(url);
      
      const klines = raw.map((k) => ({
        openTime: k[0] as number,
        open: parseFloat(k[1] as string),
        high: parseFloat(k[2] as string),
        low: parseFloat(k[3] as string),
        close: parseFloat(k[4] as string),
        volume: parseFloat(k[5] as string),
        closeTime: k[6] as number,
      }));
      
      // CRITICAL: Store last known REAL klines and prices for fallback
      lastKnownRealKlines.set(symbol, klines);
      if (klines.length > 0) {
        lastKnownRealPrices.set(symbol, klines[klines.length - 1].close);
      }
      
      klineCache.set(cacheKey, klines);
      return klines;
    } catch (err) {
      console.error(`Failed to fetch klines for ${symbol}:`, err);
      useFallbackData = true;
      const fallback = generateMockKlines(symbol, klineLimit);
      klineCache.set(cacheKey, fallback);
      return fallback;
    }
  });
}

export async function getAllMarkPrices(): Promise<Map<string, string>> {
  if (useFallbackData) {
    const tickers = await getTopMovers();
    const map = new Map<string, string>();
    for (const t of tickers) {
      const variation = 1 + (Math.random() - 0.5) * 0.002;
      map.set(t.symbol, (parseFloat(t.lastPrice) * variation).toString());
    }
    return map;
  }

  try {
    const { data } = await markPriceCache.getOrFetchWithStale("all", async () => {
      const url = `${config.binance.baseUrl}/fapi/v1/premiumIndex`;
      const prices = await fetchWithRetry<PremiumIndex[]>(url);
      const map = new Map<string, string>();
      for (const p of prices) {
        map.set(p.symbol, p.markPrice);
      }
      return map;
    });
    
    return data;
  } catch (err) {
    useFallbackData = true;
    const tickers = await getTopMovers();
    const map = new Map<string, string>();
    for (const t of tickers) {
      map.set(t.symbol, t.lastPrice);
    }
    return map;
  }
}

export async function getMarkPrice(symbol: string): Promise<string | null> {
  const prices = await getAllMarkPrices();
  return prices.get(symbol) || null;
}

export async function fetchCommodityTicker(symbol: string): Promise<{ lastPrice: string; priceChangePercent: string } | null> {
  try {
    const url = `${config.binance.baseUrl}/fapi/v1/ticker/24hr?symbol=${symbol}`;
    const data = await fetch(url, { signal: AbortSignal.timeout(5000) });
    if (!data.ok) return null;
    const json = await data.json() as { lastPrice: string; priceChangePercent: string };
    return json;
  } catch {
    return null;
  }
}

let refreshInterval: ReturnType<typeof setInterval> | null = null;

export function startTopMoversRefresh(): void {
  if (refreshInterval) return;
  
  getTopMovers().catch(console.error);
  
  refreshInterval = setInterval(() => {
    getTopMovers().catch(console.error);
  }, config.refreshTopSeconds * 1000);
}

export function stopTopMoversRefresh(): void {
  if (refreshInterval) {
    clearInterval(refreshInterval);
    refreshInterval = null;
  }
}

export async function getOrderBook(symbol: string, limit = 20): Promise<OrderBook> {
  const cacheKey = `${symbol}-${limit}`;
  const cached = orderBookCache.get(cacheKey);
  if (cached) return cached;

  if (useFallbackData) {
    return generateMockOrderBook(symbol);
  }

  try {
    const url = `${config.binance.baseUrl}/fapi/v1/depth?symbol=${symbol}&limit=${limit}`;
    const response = await fetchWithRetry<OrderBookResponse>(url);

    const orderBook: OrderBook = {
      symbol,
      bids: response.bids.map(([price, qty]) => ({
        price: parseFloat(price),
        qty: parseFloat(qty),
      })),
      asks: response.asks.map(([price, qty]) => ({
        price: parseFloat(price),
        qty: parseFloat(qty),
      })),
      timestamp: Date.now(),
    };

    orderBookCache.set(cacheKey, orderBook);
    return orderBook;
  } catch (err) {
    console.error(`Failed to fetch order book for ${symbol}:`, err);
    return generateMockOrderBook(symbol);
  }
}

function generateMockOrderBook(symbol: string): OrderBook {
  const basePrices: Record<string, number> = {
    BTCUSDT: 67000, ETHUSDT: 3500, BNBUSDT: 580, SOLUSDT: 145,
  };
  const basePrice = basePrices[symbol] || 1;
  const spread = basePrice * 0.0001;

  const bids: { price: number; qty: number }[] = [];
  const asks: { price: number; qty: number }[] = [];

  for (let i = 0; i < 20; i++) {
    bids.push({
      price: basePrice - spread * (i + 1),
      qty: 1000 + Math.random() * 5000,
    });
    asks.push({
      price: basePrice + spread * (i + 1),
      qty: 1000 + Math.random() * 5000,
    });
  }

  return { symbol, bids, asks, timestamp: Date.now() };
}

export function calculateSlippage(
  orderBook: OrderBook,
  side: "BUY" | "SELL",
  notionalUsd: number,
  markPrice: number
): SlippageResult {
  const levels = side === "BUY" ? orderBook.asks : orderBook.bids;

  if (levels.length === 0) {
    return {
      executionPrice: markPrice,
      slippagePct: 0,
      filledQty: notionalUsd / markPrice,
      partialFill: false,
    };
  }

  let remainingNotional = notionalUsd;
  let totalQty = 0;
  let totalCost = 0;

  for (const level of levels) {
    const levelNotional = level.price * level.qty;

    if (remainingNotional <= levelNotional) {
      const qtyAtLevel = remainingNotional / level.price;
      totalQty += qtyAtLevel;
      totalCost += remainingNotional;
      remainingNotional = 0;
      break;
    } else {
      totalQty += level.qty;
      totalCost += levelNotional;
      remainingNotional -= levelNotional;
    }
  }

  const partialFill = remainingNotional > 0;

  if (partialFill && remainingNotional > 0) {
    const lastPrice = levels[levels.length - 1]?.price || markPrice;
    const extraSlip = side === "BUY" ? 1.005 : 0.995;
    const worstPrice = lastPrice * extraSlip;
    const remainingQty = remainingNotional / worstPrice;
    totalQty += remainingQty;
    totalCost += remainingNotional;
  }

  const executionPrice = totalQty > 0 ? totalCost / totalQty : markPrice;
  const slippagePct = ((executionPrice - markPrice) / markPrice) * 100;

  return {
    executionPrice,
    slippagePct: side === "BUY" ? Math.abs(slippagePct) : -slippagePct,
    filledQty: totalQty,
    partialFill,
  };
}

export async function fetchKlinesForOptimizer(
  symbols: string[],
  days: number
): Promise<Map<string, RawKline[]>> {
  const result = new Map<string, RawKline[]>();
  const limit = Math.min(days * 48, 1500);
  
  for (const symbol of symbols) {
    try {
      const klines = await getKlines(symbol, "30m", limit);
      if (klines.length > 0) {
        result.set(symbol, klines);
      }
    } catch (err) {
      console.error(`[OPTIMIZER] Failed to fetch klines for ${symbol}:`, err);
    }
    await new Promise(r => setTimeout(r, 50));
  }
  
  return result;
}

export async function get24hrTickers(): Promise<Ticker24h[]> {
  return getTopMovers(100);
}

// ==================== OPTIMIZER PRO API FUNCTIONS ====================

export interface FundingRate {
  symbol: string;
  fundingRate: number;
  fundingTime: number;
}

export interface MarkPriceData {
  symbol: string;
  markPrice: number;
  indexPrice: number;
  time: number;
}

// Fetch historical funding rates for a symbol
export async function fetchFundingHistory(
  symbol: string,
  startTime: number,
  endTime: number
): Promise<FundingRate[]> {
  const url = `${config.binance.baseUrl}/fapi/v1/fundingRate?symbol=${symbol}&startTime=${startTime}&endTime=${endTime}&limit=1000`;
  
  try {
    const data = await fetchWithTokenBucket<Array<{
      symbol: string;
      fundingRate: string;
      fundingTime: number;
    }>>(url);
    
    return data.map(item => ({
      symbol: item.symbol,
      fundingRate: parseFloat(item.fundingRate),
      fundingTime: item.fundingTime,
    }));
  } catch (err) {
    console.warn(`[PRO] Failed to fetch funding history for ${symbol}:`, err);
    return [];
  }
}

// Fetch current funding rate for approximation mode
export async function fetchCurrentFundingRate(symbol: string): Promise<number> {
  try {
    // Get the funding rate from premium index endpoint
    const url = `${config.binance.baseUrl}/fapi/v1/premiumIndex?symbol=${symbol}`;
    const data = await fetchWithTokenBucket<{
      symbol: string;
      lastFundingRate: string;
      nextFundingTime: number;
    }>(url);
    
    return parseFloat(data.lastFundingRate);
  } catch (err) {
    console.warn(`[PRO] Failed to fetch current funding rate for ${symbol}:`, err);
    return 0.0001; // Default funding rate (0.01%)
  }
}

// Calculate funding cost for a position
export function calculateFundingCost(
  notional: number,
  fundingRates: FundingRate[],
  entryTime: number,
  exitTime: number,
  side: "LONG" | "SHORT"
): { cost: number; eventsCount: number } {
  let totalCost = 0;
  let eventsCount = 0;
  
  for (const fr of fundingRates) {
    if (fr.fundingTime >= entryTime && fr.fundingTime <= exitTime) {
      // Long pays positive funding, Short pays negative funding
      const payment = side === "LONG" 
        ? notional * fr.fundingRate  // Long pays when positive
        : notional * -fr.fundingRate; // Short pays when negative
      totalCost += payment;
      eventsCount++;
    }
  }
  
  return { cost: totalCost, eventsCount };
}

// Approximate funding cost using current rate prorated by holding time
export function approximateFundingCost(
  notional: number,
  currentFundingRate: number,
  holdingTimeMs: number,
  side: "LONG" | "SHORT"
): { cost: number; eventsCount: number } {
  const fundingInterval = 8 * 60 * 60 * 1000; // 8 hours
  const fundingEvents = Math.floor(holdingTimeMs / fundingInterval);
  
  const payment = side === "LONG"
    ? notional * currentFundingRate * fundingEvents
    : notional * -currentFundingRate * fundingEvents;
  
  return { cost: payment, eventsCount: fundingEvents };
}

// Fetch klines for a specific time segment (for walk-forward optimization)
export async function fetchKlinesSegmented(
  symbol: string,
  interval: string,
  startTime: number,
  endTime: number,
  useLiveApi: boolean = true
): Promise<{ klines: RawKline[]; stats: KlineFetchStats }> {
  const startFetch = Date.now();
  const days = Math.ceil((endTime - startTime) / (24 * 60 * 60 * 1000));
  const cacheKey = `${symbol}_${interval}_${startTime}_${endTime}`;
  
  // 1. Check memory cache
  const memCached = optimizerKlineCache.get(cacheKey);
  if (memCached) {
    return {
      klines: memCached,
      stats: { cacheHit: true, diskHit: false, fetchTimeMs: Date.now() - startFetch },
    };
  }
  
  // 2. Check disk cache (with segment-based key)
  const diskCached = await readKlinesFromDisk<RawKline>(
    `${symbol}_${startTime}_${endTime}`, 
    interval, 
    days, 
    6 // 6 hour TTL
  );
  
  if (diskCached && diskCached.length > 0) {
    optimizerKlineCache.set(cacheKey, diskCached);
    return {
      klines: diskCached,
      stats: { cacheHit: false, diskHit: true, fetchTimeMs: Date.now() - startFetch },
    };
  }
  
  // 3. Fetch from API
  const baseUrl = useLiveApi ? config.binance.baseUrl : OPTIMIZER_BINANCE_URL;
  const allKlines: RawKline[] = [];
  let currentStart = startTime;
  
  try {
    while (currentStart < endTime) {
      const url = `${baseUrl}/fapi/v1/klines?symbol=${symbol}&interval=${interval}&limit=1500&startTime=${currentStart}&endTime=${endTime}`;
      const raw = await fetchWithTokenBucket<Array<(string | number)[]>>(url);
      
      if (!raw || raw.length === 0) break;
      
      for (const k of raw) {
        const kline: RawKline = {
          openTime: k[0] as number,
          open: parseFloat(k[1] as string),
          high: parseFloat(k[2] as string),
          low: parseFloat(k[3] as string),
          close: parseFloat(k[4] as string),
          volume: parseFloat(k[5] as string),
          closeTime: k[6] as number,
        };
        allKlines.push(kline);
      }
      
      currentStart = (raw[raw.length - 1][6] as number) + 1;
    }
    
    // Deduplicate and sort
    const uniqueKlines = Array.from(
      new Map(allKlines.map(k => [k.openTime, k])).values()
    ).sort((a, b) => a.openTime - b.openTime);
    
    // Cache to memory and disk
    if (uniqueKlines.length > 0) {
      optimizerKlineCache.set(cacheKey, uniqueKlines);
      await writeKlinesToDisk(`${symbol}_${startTime}_${endTime}`, interval, days, uniqueKlines);
    }
    
    return {
      klines: uniqueKlines,
      stats: { cacheHit: false, diskHit: false, fetchTimeMs: Date.now() - startFetch },
    };
  } catch (err) {
    console.warn(`[PRO] Failed to fetch segmented klines for ${symbol}:`, err);
    return {
      klines: [],
      stats: { cacheHit: false, diskHit: false, fetchTimeMs: Date.now() - startFetch },
    };
  }
}

// Calculate dynamic slippage based on ATR
export function calculateDynamicSlippage(
  klines: RawKline[],
  price: number,
  baseSlippageBps: number,
  slippageK: number
): number {
  if (klines.length < 14) {
    return baseSlippageBps / 10000; // Return base slippage as decimal
  }
  
  // Calculate ATR (14-period average true range)
  let atrSum = 0;
  for (let i = klines.length - 14; i < klines.length; i++) {
    const k = klines[i];
    const prevK = klines[i - 1] || k;
    const tr = Math.max(
      k.high - k.low,
      Math.abs(k.high - prevK.close),
      Math.abs(k.low - prevK.close)
    );
    atrSum += tr;
  }
  const atr = atrSum / 14;
  
  // Dynamic slippage = base + k * (ATR / price)
  const atrPct = atr / price;
  const dynamicSlippage = (baseSlippageBps / 10000) + (slippageK * atrPct);
  
  return dynamicSlippage;
}

// Export data source health info
export function getDataSourceHealth(): {
  useFallbackData: boolean;
  baseUrl: string;
  lastKnownPricesCount: number;
} {
  return {
    useFallbackData,
    baseUrl: config.binance.baseUrl,
    lastKnownPricesCount: lastKnownRealPrices.size,
  };
}

// Paginated kline fetching for optimizer with diagnostics
export interface KlineFetchResult {
  klines: RawKline[];
  barsCount: number;
  error?: string;
  skippedReason?: string;
  firstTime?: number;
  lastTime?: number;
}

// Testnet URL for optimizer - bypasses geo-restrictions for historical data
const OPTIMIZER_BINANCE_URL = "https://testnet.binancefuture.com";

// Cache optimizer klines for 10 minutes to avoid re-fetching
const optimizerKlineCache = new TTLCache<RawKline[]>(10 * 60 * 1000);

export interface KlineFetchStats {
  cacheHit: boolean;
  diskHit: boolean;
  fetchTimeMs: number;
}

export async function fetchKlinesPagedForOptimizer(
  symbol: string,
  days: number,
  diskCacheTTLHours: number = 6
): Promise<KlineFetchResult & { stats?: KlineFetchStats }> {
  const startFetch = Date.now();
  const cacheKey = `${symbol}_${days}d`;
  
  // 1. Check memory cache first
  const memCached = optimizerKlineCache.get(cacheKey);
  if (memCached) {
    return {
      klines: memCached,
      barsCount: memCached.length,
      firstTime: memCached[0]?.openTime,
      lastTime: memCached[memCached.length - 1]?.openTime,
      stats: { cacheHit: true, diskHit: false, fetchTimeMs: Date.now() - startFetch },
    };
  }
  
  // 2. Check disk cache
  const diskCached = await readKlinesFromDisk<RawKline>(symbol, "30m", days, diskCacheTTLHours);
  if (diskCached && diskCached.length >= 60) {
    optimizerKlineCache.set(cacheKey, diskCached);
    return {
      klines: diskCached,
      barsCount: diskCached.length,
      firstTime: diskCached[0]?.openTime,
      lastTime: diskCached[diskCached.length - 1]?.openTime,
      stats: { cacheHit: false, diskHit: true, fetchTimeMs: Date.now() - startFetch },
    };
  }

  const now = Date.now();
  const startTime = now - days * 24 * 60 * 60 * 1000;
  const barsNeeded = Math.ceil((days * 24 * 60) / 30);
  const optimizerBaseUrl = OPTIMIZER_BINANCE_URL;

  const allKlines: RawKline[] = [];
  let currentStart = startTime;
  const maxPages = Math.ceil(barsNeeded / 1500);

  try {
    for (let page = 0; page < maxPages && currentStart < now; page++) {
      const url = `${optimizerBaseUrl}/fapi/v1/klines?symbol=${symbol}&interval=30m&limit=1500&startTime=${currentStart}`;
      const raw = await fetchWithTokenBucket<Array<(string | number)[]>>(url);
      
      if (!raw || raw.length === 0) break;
      
      for (const k of raw) {
        const kline: RawKline = {
          openTime: k[0] as number,
          open: parseFloat(k[1] as string),
          high: parseFloat(k[2] as string),
          low: parseFloat(k[3] as string),
          close: parseFloat(k[4] as string),
          volume: parseFloat(k[5] as string),
          closeTime: k[6] as number,
        };
        allKlines.push(kline);
      }
      
      currentStart = (raw[raw.length - 1][6] as number) + 1;
    }

    const uniqueKlines = Array.from(
      new Map(allKlines.map(k => [k.openTime, k])).values()
    ).sort((a, b) => a.openTime - b.openTime);

    if (uniqueKlines.length === 0) {
      return {
        klines: [],
        barsCount: 0,
        skippedReason: "NO_BARS",
        error: "API returned no data",
        stats: { cacheHit: false, diskHit: false, fetchTimeMs: Date.now() - startFetch },
      };
    }

    if (uniqueKlines.length < 60) {
      return {
        klines: uniqueKlines,
        barsCount: uniqueKlines.length,
        skippedReason: `BARS_TOO_FEW(${uniqueKlines.length}<60)`,
        stats: { cacheHit: false, diskHit: false, fetchTimeMs: Date.now() - startFetch },
      };
    }

    // Store to memory, disk, and fallback caches
    lastKnownRealKlines.set(symbol, uniqueKlines);
    if (uniqueKlines.length > 0) {
      lastKnownRealPrices.set(symbol, uniqueKlines[uniqueKlines.length - 1].close);
    }
    optimizerKlineCache.set(cacheKey, uniqueKlines);
    await writeKlinesToDisk(symbol, "30m", days, uniqueKlines, diskCacheTTLHours);

    return {
      klines: uniqueKlines,
      barsCount: uniqueKlines.length,
      firstTime: uniqueKlines[0].openTime,
      lastTime: uniqueKlines[uniqueKlines.length - 1].closeTime,
      stats: { cacheHit: false, diskHit: false, fetchTimeMs: Date.now() - startFetch },
    };
  } catch (err: any) {
    const errorMsg = err.message || String(err);
    
    if (errorMsg.includes("451") || errorMsg.includes("Geo")) {
      return {
        klines: [],
        barsCount: 0,
        skippedReason: "API_GEO_BLOCKED",
        error: errorMsg,
      };
    }
    
    if (errorMsg.includes("429")) {
      return {
        klines: [],
        barsCount: 0,
        skippedReason: "API_RATE_LIMITED",
        error: errorMsg,
      };
    }
    
    return {
      klines: [],
      barsCount: 0,
      skippedReason: "API_ERROR",
      error: errorMsg,
    };
  }
}

export async function getExecutionPrice(
  symbol: string,
  side: "BUY" | "SELL",
  notionalUsd: number,
  markPrice: number
): Promise<{ price: number; slippagePct: number }> {
  try {
    const orderBook = await getOrderBook(symbol, 50);
    const result = calculateSlippage(orderBook, side, notionalUsd, markPrice);
    
    console.log(
      `[SLIPPAGE] ${symbol} ${side} $${notionalUsd.toFixed(0)}: ` +
      `mark=$${markPrice.toFixed(6)} exec=$${result.executionPrice.toFixed(6)} ` +
      `slip=${result.slippagePct.toFixed(3)}%${result.partialFill ? " (partial)" : ""}`
    );

    return {
      price: result.executionPrice,
      slippagePct: result.slippagePct,
    };
  } catch (err) {
    console.error(`[SLIPPAGE] Error for ${symbol}:`, err);
    return { price: markPrice, slippagePct: 0 };
  }
}
