import { db } from "./db";
import { eq } from "drizzle-orm";
import { getExecutionPrice } from "./binance";
import {
  shortLabTrades,
  shortLabPositions,
  shortLabAccountState,
  type InsertShortLabTrade,
  type InsertShortLabPosition,
  type ShortLabPosition,
  type ShortLabTrade,
  type ShortLabState,
  type ShortLabSettings,
  type ShortLabExitPlan,
  type ShortLabEntryMode,
  type BiRegimeInfo,
  type Kline
} from "@shared/schema";
import { canOpen, tryClose, recordOpenResult, recordCloseResult, computeTpMovePct } from "./guards/exitGuard";
import { logTradeEvent } from "./guards/tradeLogger";
import { notifyOpenPosition, notifyClosePosition } from "./notify";

interface SignalTriggerState {
  lastTriggeredAt: number;
  lastCandleTime: number;
}

interface ShortS1Watch {
  symbol: string;
  startCandleTime: number;
  peakHigh: number;
  rejectCandleRsi: number;
  ema10AtReject: number;
  ema20AtReject: number;
  expireCandleTime: number;
}

interface ShortS2Watch {
  symbol: string;
  breakdownCandleTime: number;
  ema20AtBreakdown: number;
  expireCandleTime: number;
  retestSeen: boolean;
}

function calculateEMA(closes: number[], period: number): number {
  if (closes.length < period) return closes[closes.length - 1] || 0;
  const k = 2 / (period + 1);
  let ema = closes.slice(0, period).reduce((a, b) => a + b, 0) / period;
  for (let i = period; i < closes.length; i++) {
    ema = closes[i] * k + ema * (1 - k);
  }
  return ema;
}

function calculateRSI(closes: number[], period: number = 14): number {
  if (closes.length < period + 1) return 50;
  let gains = 0, losses = 0;
  for (let i = closes.length - period; i < closes.length; i++) {
    const diff = closes[i] - closes[i - 1];
    if (diff > 0) gains += diff;
    else losses -= diff;
  }
  const avgGain = gains / period;
  const avgLoss = losses / period;
  if (avgLoss === 0) return 100;
  const rs = avgGain / avgLoss;
  return 100 - 100 / (1 + rs);
}

class ShortLabEngine {
  private static readonly DEFAULT_SETTINGS: ShortLabSettings = {
    initialEquityUSDT: 1000,
    marginPerTradeUSDT: 200,
    leverage: 15,
    maxOpenPositions: 1,
    feeRate: 0.0004,
    slMode: "STRUCTURE",
    stopLossPct: 0.03,
    cooldownMs: 60000,
    maxDownDist20Entry: -0.08,
    maxDownDist20S1: -0.06,
    enableS1: true,
    enableS2: true,
    enableTimeStop: true,
    peakZoneBuffer: 0.006,
    rejectWickBody: 1.5,
    rsiRejectLevel: 60,
    shortRetestBand: 0.002,
    timeStopBars: 12,
    stopBuffer: 0.004,
    demandZoneBuffer: 0.006,
  };

  private settings: ShortLabSettings;
  private cash: number;
  private realizedPnl: number = 0;
  private totalFees: number = 0;
  private positions: Map<string, ShortLabPosition> = new Map();
  private trades: ShortLabTrade[] = [];
  private winningTrades: number = 0;
  private totalClosedTrades: number = 0;
  private isPaused: boolean = false;
  private autoEnabled: boolean = true;
  private signalTriggers: Map<string, SignalTriggerState> = new Map();
  private shortS1Watches: Map<string, ShortS1Watch> = new Map();
  private shortS2Watches: Map<string, ShortS2Watch> = new Map();
  private tradeCounter: number = 0;
  private klineCache: Map<string, Kline[]> = new Map();
  private regimeCache: Map<string, BiRegimeInfo> = new Map();
  private initialized: boolean = false;
  private saveDebounce: NodeJS.Timeout | null = null;

  constructor() {
    this.settings = { ...ShortLabEngine.DEFAULT_SETTINGS };
    this.cash = this.settings.initialEquityUSDT;
  }

  async initialize(): Promise<void> {
    if (this.initialized) return;

    try {
      const accountStates = await db.select().from(shortLabAccountState).limit(1);

      if (accountStates.length > 0) {
        const state = accountStates[0];
        this.cash = state.cash;
        this.realizedPnl = state.realizedPnl;
        this.totalFees = state.totalFees;
        this.winningTrades = state.winningTrades;
        this.totalClosedTrades = state.totalClosedTrades;
        this.isPaused = state.isPaused;
        this.autoEnabled = !state.isPaused;
        this.tradeCounter = state.tradeCounter;
        if (state.settings) {
          this.settings = { ...ShortLabEngine.DEFAULT_SETTINGS, ...(state.settings as Partial<ShortLabSettings>) };
        }
        console.log(`[SHORTLAB] Loaded account: cash=$${this.cash.toFixed(2)}, realizedPnl=$${this.realizedPnl.toFixed(2)}`);
      } else {
        await this.saveAccountState();
        console.log("[SHORTLAB] Created new account state");
      }

      const dbPositions = await db.select().from(shortLabPositions);
      for (const dbPos of dbPositions) {
        const position: ShortLabPosition = {
          id: dbPos.visibleId,
          symbol: dbPos.symbol,
          entryPrice: dbPos.entryPrice,
          markPrice: dbPos.markPrice,
          qty: dbPos.qty,
          qtyRemaining: dbPos.qtyRemaining,
          notional: dbPos.notional,
          leverage: dbPos.leverage,
          marginUsed: dbPos.marginUsed,
          unrealizedPnl: dbPos.unrealizedPnl,
          unrealizedPnlPercent: dbPos.unrealizedPnlPercent,
          stopLossPrice: dbPos.stopLossPrice,
          openedAt: dbPos.openedAt,
          signalReason: dbPos.signalReason,
          entryMode: dbPos.entryMode as ShortLabEntryMode,
          exitPlan: dbPos.exitPlan as ShortLabExitPlan,
          status: "OPEN",
          exitFlags: {},
        };
        this.positions.set(dbPos.symbol, position);
      }
      console.log(`[SHORTLAB] Loaded ${this.positions.size} positions`);

      const dbTrades = await db.select().from(shortLabTrades).orderBy(shortLabTrades.timestamp);
      for (const dbTrade of dbTrades) {
        const trade: ShortLabTrade = {
          id: dbTrade.visibleId,
          timestamp: dbTrade.timestamp,
          symbol: dbTrade.symbol,
          action: dbTrade.action,
          price: dbTrade.price,
          qty: dbTrade.qty,
          notional: dbTrade.notional,
          fee: dbTrade.fee,
          pnl: dbTrade.pnl,
          reason: dbTrade.reason,
        };
        this.trades.push(trade);
      }
      console.log(`[SHORTLAB] Loaded ${this.trades.length} trades`);

      this.initialized = true;
    } catch (error) {
      console.error("[SHORTLAB] Init error:", error);
      this.initialized = true;
    }
  }

  private async saveAccountState(): Promise<void> {
    try {
      const existing = await db.select().from(shortLabAccountState).limit(1);
      const stateData = {
        cash: this.cash,
        realizedPnl: this.realizedPnl,
        totalFees: this.totalFees,
        winningTrades: this.winningTrades,
        totalClosedTrades: this.totalClosedTrades,
        isPaused: this.isPaused,
        tradeCounter: this.tradeCounter,
        settings: this.settings,
      };

      if (existing.length > 0) {
        await db.update(shortLabAccountState)
          .set(stateData)
          .where(eq(shortLabAccountState.id, existing[0].id));
      } else {
        await db.insert(shortLabAccountState).values(stateData);
      }
    } catch (error) {
      console.error("[SHORTLAB] Failed to save account:", error);
    }
  }

  private scheduleSave(): void {
    if (this.saveDebounce) clearTimeout(this.saveDebounce);
    this.saveDebounce = setTimeout(() => {
      this.saveAccountState();
    }, 3000);
  }

  async reset(): Promise<void> {
    this.cash = this.settings.initialEquityUSDT;
    this.realizedPnl = 0;
    this.totalFees = 0;
    this.winningTrades = 0;
    this.totalClosedTrades = 0;
    this.tradeCounter = 0;
    this.positions.clear();
    this.trades = [];
    this.shortS1Watches.clear();
    this.shortS2Watches.clear();
    this.signalTriggers.clear();

    await db.delete(shortLabPositions);
    await db.delete(shortLabTrades);
    await this.saveAccountState();
    console.log("[SHORTLAB] Account reset");
  }

  async toggleAuto(): Promise<boolean> {
    this.autoEnabled = !this.autoEnabled;
    this.isPaused = !this.autoEnabled;
    await this.saveAccountState();
    console.log(`[SHORTLAB] Auto trading ${this.autoEnabled ? "ENABLED" : "PAUSED"}`);
    return this.autoEnabled;
  }

  async updateSettings(newSettings: Partial<ShortLabSettings>): Promise<void> {
    const capitalChanged = newSettings.initialEquityUSDT !== undefined &&
      newSettings.initialEquityUSDT !== this.settings.initialEquityUSDT;

    this.settings = { ...this.settings, ...newSettings };

    if (capitalChanged) {
      await this.reset();
    } else {
      await this.saveAccountState();
    }
    console.log("[SHORTLAB] Settings updated:", this.settings);
  }

  getSettings(): ShortLabSettings {
    return { ...this.settings };
  }

  classifyRegime(klines: Kline[]): BiRegimeInfo {
    if (klines.length < 30) {
      return { regime: "RANGE", reasons: ["Insufficient data"] };
    }

    const closes = klines.map(k => k.close);
    const close = closes[closes.length - 1];
    const ema20 = calculateEMA(closes, 20);
    const rsi = calculateRSI(closes);
    const priceDistance20 = (close - ema20) / ema20;

    const close3ago = closes[closes.length - 4] || close;
    const burstPct3 = (close / close3ago) - 1;

    const ema20_now = ema20;
    const ema20_prev = calculateEMA(closes.slice(0, -3), 20);
    const ema20Falling = ema20_now < ema20_prev;

    const reasons: string[] = [];

    if (rsi <= 22 || priceDistance20 <= -0.10 || burstPct3 <= -0.18) {
      reasons.push(`RSI=${rsi.toFixed(1)}, dist20=${(priceDistance20 * 100).toFixed(1)}%, burst3=${(burstPct3 * 100).toFixed(1)}%`);
      return { regime: "PARABOLIC_DOWN", reasons };
    }

    if (rsi >= 78 || priceDistance20 >= 0.10 || burstPct3 >= 0.18) {
      reasons.push(`RSI=${rsi.toFixed(1)}, dist20=${(priceDistance20 * 100).toFixed(1)}%`);
      return { regime: "PARABOLIC_UP", reasons };
    }

    if (close < ema20 && ema20Falling && rsi < 45) {
      reasons.push(`Close < EMA20, EMA20 falling, RSI=${rsi.toFixed(1)}`);
      return { regime: "TREND_DOWN", reasons };
    }

    if (close > ema20 && !ema20Falling && rsi > 55) {
      reasons.push(`Close > EMA20, EMA20 rising, RSI=${rsi.toFixed(1)}`);
      return { regime: "TREND_UP", reasons };
    }

    reasons.push("Range-bound market");
    return { regime: "RANGE", reasons };
  }

  private calculateIndicators(klines: Kline[]) {
    if (klines.length < 100) return null;

    const closes = klines.map(k => k.close);
    const highs = klines.map(k => k.high);
    const lows = klines.map(k => k.low);
    const volumes = klines.map(k => k.volume);

    const close = closes[closes.length - 1];
    const high = highs[highs.length - 1];
    const low = lows[lows.length - 1];
    const open = klines[klines.length - 1].open;
    const candleTime = klines[klines.length - 1].openTime;

    const ema10 = calculateEMA(closes, 10);
    const ema20 = calculateEMA(closes, 20);
    const rsi = calculateRSI(closes);
    const priceDistance20 = (close - ema20) / ema20;

    const volNow = volumes[volumes.length - 1];
    const volAvg20 = volumes.slice(-20).reduce((a, b) => a + b, 0) / 20;
    const volRatio = volNow / volAvg20;

    const peakHighs = highs.slice(-96);
    const peakHigh = Math.max(...peakHighs);

    const demandLows = lows.slice(-96);
    const demandLow = Math.min(...demandLows);

    const body = Math.abs(close - open);
    const upperWick = high - Math.max(close, open);
    const wickBodyRatio = body > 0 ? upperWick / body : 0;

    const ema20_now = ema20;
    const ema20_prev1 = calculateEMA(closes.slice(0, -1), 20);
    const ema20_prev2 = calculateEMA(closes.slice(0, -2), 20);
    const ema20_prev3 = calculateEMA(closes.slice(0, -3), 20);
    const ema20AvgPrev = (ema20_prev1 + ema20_prev2 + ema20_prev3) / 3;
    const ema20SlopeNegative = ema20_now < ema20AvgPrev;

    const rsiPrev = calculateRSI(closes.slice(0, -1));
    const rsiCrossedBelow = rsiPrev > this.settings.rsiRejectLevel && rsi <= this.settings.rsiRejectLevel;

    return {
      close, high, low, open, candleTime,
      ema10, ema20, rsi, priceDistance20,
      volNow, volAvg20, volRatio,
      peakHigh, demandLow,
      wickBodyRatio,
      ema20SlopeNegative,
      rsiCrossedBelow,
      rsiPrev
    };
  }

  private canTrigger(symbol: string, klines: Kline[]): boolean {
    const now = Date.now();
    const candleTime = klines[klines.length - 1]?.openTime || 0;
    const state = this.signalTriggers.get(symbol);

    if (!state) return true;

    if (state.lastCandleTime === candleTime) return false;
    if (now - state.lastTriggeredAt < this.settings.cooldownMs) return false;

    return true;
  }

  private recordTrigger(symbol: string, candleTime: number): void {
    this.signalTriggers.set(symbol, {
      lastTriggeredAt: Date.now(),
      lastCandleTime: candleTime,
    });
  }

  async processSignals(
    symbol: string,
    klines: Kline[],
    markPrice: number
  ): Promise<void> {
    if (!this.autoEnabled) return;
    if (!this.initialized) await this.initialize();

    this.klineCache.set(symbol, klines);
    const regime = this.classifyRegime(klines);
    this.regimeCache.set(symbol, regime);

    await this.processShortS1Watch(symbol, klines, markPrice, regime);
    await this.processShortS2Watch(symbol, klines, markPrice, regime);

    if (this.positions.has(symbol)) return;
    if (this.positions.size >= this.settings.maxOpenPositions) return;
    if (this.cash < this.settings.marginPerTradeUSDT) return;
    if (!this.canTrigger(symbol, klines)) return;

    const ind = this.calculateIndicators(klines);
    if (!ind) return;

    const { ema10, ema20, rsi, priceDistance20, volRatio, peakHigh, close, high, wickBodyRatio, candleTime, rsiCrossedBelow, open } = ind;

    if (regime.regime === "PARABOLIC_DOWN") return;
    if (priceDistance20 < this.settings.maxDownDist20Entry) return;
    if (rsi < 28) return;

    if (this.settings.enableS1) {
      const touchesPeakZone = high >= peakHigh * (1 - this.settings.peakZoneBuffer);
      const isRejection = wickBodyRatio >= this.settings.rejectWickBody && close <= open;

      if (touchesPeakZone && isRejection && priceDistance20 >= this.settings.maxDownDist20S1) {
        if (!this.shortS1Watches.has(symbol)) {
          const watch: ShortS1Watch = {
            symbol,
            startCandleTime: candleTime,
            peakHigh,
            rejectCandleRsi: rsi,
            ema10AtReject: ema10,
            ema20AtReject: ema20,
            expireCandleTime: candleTime + 6 * 30 * 60 * 1000,
          };
          this.shortS1Watches.set(symbol, watch);
          console.log(`[SHORTLAB] S1 WATCH START ${symbol}: peak=${peakHigh.toFixed(6)}, RSI=${rsi.toFixed(1)}, wick/body=${wickBodyRatio.toFixed(2)}`);
        }
      }
    }

    if (this.settings.enableS2) {
      const breakdown = close < ema20 && volRatio >= 1.2;
      if (breakdown && !this.shortS2Watches.has(symbol)) {
        const watch: ShortS2Watch = {
          symbol,
          breakdownCandleTime: candleTime,
          ema20AtBreakdown: ema20,
          expireCandleTime: candleTime + 6 * 30 * 60 * 1000,
          retestSeen: false,
        };
        this.shortS2Watches.set(symbol, watch);
        console.log(`[SHORTLAB] S2 WATCH START ${symbol}: breakdown @ ${close.toFixed(6)} < EMA20=${ema20.toFixed(6)}, vol=${volRatio.toFixed(2)}x`);
      }
    }
  }

  private async processShortS1Watch(
    symbol: string,
    klines: Kline[],
    markPrice: number,
    regime: BiRegimeInfo
  ): Promise<void> {
    const watch = this.shortS1Watches.get(symbol);
    if (!watch) return;

    const ind = this.calculateIndicators(klines);
    if (!ind) return;

    const { close, candleTime, ema10, ema20, rsi, priceDistance20, volRatio, rsiCrossedBelow } = ind;

    if (candleTime >= watch.expireCandleTime) {
      this.shortS1Watches.delete(symbol);
      console.log(`[SHORTLAB] S1 WATCH EXPIRED ${symbol}`);
      return;
    }

    if (regime.regime === "PARABOLIC_DOWN" || regime.regime === "PARABOLIC_UP") {
      this.shortS1Watches.delete(symbol);
      return;
    }

    if (priceDistance20 < this.settings.maxDownDist20S1 || rsi < 28) {
      this.shortS1Watches.delete(symbol);
      console.log(`[SHORTLAB] S1 WATCH CANCELLED ${symbol}: chase protection`);
      return;
    }

    const confirmClose = close < ema10;
    const confirmRsi = rsi < this.settings.rsiRejectLevel || rsiCrossedBelow;

    if (confirmClose && confirmRsi && candleTime > watch.startCandleTime) {
      this.shortS1Watches.delete(symbol);

      if (this.positions.has(symbol) || this.positions.size >= this.settings.maxOpenPositions) return;
      if (this.cash < this.settings.marginPerTradeUSDT) return;

      const guardCheck = canOpen(symbol, { symbol, entryPrice: markPrice });
      if (!guardCheck.allowed) {
        console.log(`[SHORTLAB] ${symbol}: Guard blocked S1 open - ${guardCheck.reason}`);
        return;
      }

      const reason = `S1: Peak=${watch.peakHigh.toFixed(4)}, RSI=${rsi.toFixed(1)} (from ${watch.rejectCandleRsi.toFixed(1)}), close=${close.toFixed(4)}<EMA10=${ema10.toFixed(4)}, dist20=${(priceDistance20 * 100).toFixed(2)}%`;

      const structureStop = watch.peakHigh * (1 + this.settings.stopBuffer);
      await this.openPosition(symbol, "S1_PEAK_REJECT", markPrice, reason, ind, structureStop);
      this.recordTrigger(symbol, candleTime);
    }
  }

  private async processShortS2Watch(
    symbol: string,
    klines: Kline[],
    markPrice: number,
    regime: BiRegimeInfo
  ): Promise<void> {
    const watch = this.shortS2Watches.get(symbol);
    if (!watch) return;

    const ind = this.calculateIndicators(klines);
    if (!ind) return;

    const { close, high, rsi, ema10, ema20, priceDistance20, candleTime, ema20SlopeNegative } = ind;

    if (candleTime >= watch.expireCandleTime) {
      this.shortS2Watches.delete(symbol);
      console.log(`[SHORTLAB] S2 WATCH EXPIRED ${symbol}`);
      return;
    }

    if (regime.regime === "PARABOLIC_DOWN" || regime.regime === "TREND_UP") {
      this.shortS2Watches.delete(symbol);
      return;
    }

    if (priceDistance20 < this.settings.maxDownDist20Entry || rsi < 28) {
      this.shortS2Watches.delete(symbol);
      console.log(`[SHORTLAB] S2 WATCH CANCELLED ${symbol}: chase protection`);
      return;
    }

    if (!watch.retestSeen) {
      const retestTouch = high >= watch.ema20AtBreakdown * (1 - this.settings.shortRetestBand);
      if (retestTouch) {
        watch.retestSeen = true;
        console.log(`[SHORTLAB] S2 RETEST SEEN ${symbol}: high=${high.toFixed(6)} touched EMA20 band`);
      }
      return;
    }

    const retestFail = close < ema20 && close < ema10 && ema20SlopeNegative;
    if (retestFail) {
      this.shortS2Watches.delete(symbol);

      if (this.positions.has(symbol) || this.positions.size >= this.settings.maxOpenPositions) return;
      if (this.cash < this.settings.marginPerTradeUSDT) return;

      const guardCheck = canOpen(symbol, { symbol, entryPrice: markPrice });
      if (!guardCheck.allowed) {
        console.log(`[SHORTLAB] ${symbol}: Guard blocked S2 open - ${guardCheck.reason}`);
        return;
      }

      const reason = `S2: Breakdown-Retest-Fail, close=${close.toFixed(4)}<EMA10=${ema10.toFixed(4)}<EMA20=${ema20.toFixed(4)}, RSI=${rsi.toFixed(1)}, dist20=${(priceDistance20 * 100).toFixed(2)}%`;

      const structureStop = watch.ema20AtBreakdown * (1 + this.settings.stopBuffer);
      await this.openPosition(symbol, "S2_BREAKDOWN_RETEST", markPrice, reason, ind, structureStop);
      this.recordTrigger(symbol, candleTime);
    }
  }

  private async openPosition(
    symbol: string,
    mode: ShortLabEntryMode,
    markPrice: number,
    reason: string,
    ind: NonNullable<ReturnType<typeof this.calculateIndicators>>,
    structureStop: number
  ): Promise<void> {
    const margin = this.settings.marginPerTradeUSDT;
    const notional = margin * this.settings.leverage;

    const { price: entryPrice, slippagePct } = await getExecutionPrice(symbol, "SELL", notional, markPrice);

    const qty = notional / entryPrice;
    const fee = notional * this.settings.feeRate;

    this.cash -= margin + fee;
    this.totalFees += fee;
    this.tradeCounter++;

    let stopLossPrice: number;
    if (this.settings.slMode === "STRUCTURE") {
      stopLossPrice = structureStop;
    } else {
      stopLossPrice = entryPrice * (1 + this.settings.stopLossPct);
    }

    const position: ShortLabPosition = {
      id: `sl-pos-${this.tradeCounter}`,
      symbol,
      entryPrice,
      markPrice: entryPrice,
      qty,
      qtyRemaining: qty,
      notional,
      leverage: this.settings.leverage,
      marginUsed: margin,
      unrealizedPnl: 0,
      unrealizedPnlPercent: 0,
      stopLossPrice,
      openedAt: Date.now(),
      signalReason: reason,
      entryMode: mode,
      status: "OPEN",
      exitFlags: {},
      exitPlan: {
        tp1Done: false,
        tp2Done: false,
        runnerMode: false,
        demandLow: ind.demandLow,
        structureStop,
        openCandleTime: ind.candleTime,
        barsHeld: 0,
        originalQty: qty,
        lastActionCandleTime: ind.candleTime,
        ema10: ind.ema10,
        ema20: ind.ema20,
      },
    };

    this.positions.set(symbol, position);

    const trade: ShortLabTrade = {
      id: `sl-trade-${this.tradeCounter}`,
      timestamp: Date.now(),
      symbol,
      action: `OPEN_${mode}`,
      price: entryPrice,
      qty,
      notional,
      fee,
      pnl: null,
      reason: `${reason} | slippage=${(slippagePct * 100).toFixed(3)}%`,
    };
    this.trades.push(trade);

    await this.savePosition(position);
    await this.saveTrade(trade);
    this.scheduleSave();

    recordOpenResult(symbol, Math.abs(slippagePct));
    const slOpenCashDelta = -(margin + fee);
    logTradeEvent({
      symbol, actionType: `OPEN_${mode}`, account: "shortlab",
      side: "SHORT", positionId: position.id, qty, notional,
      partialNotionalUsd: notional,
      entryPrice, entryMark: markPrice,
      price: entryPrice, mark: markPrice, fee,
      slippagePct: Math.abs(slippagePct), tpMovePct: 0,
      estimatedCostUsd: notional * (this.settings.feeRate * 2 + 0.002 * 2),
      expectedProfitUsd: 0,
      realizedPnl: null, unrealizedPnl: 0,
      cashDeltaUsd: slOpenCashDelta,
      reason, mode, indicators: { ema10: ind.ema10, ema20: ind.ema20, rsi: ind.rsi, dist20: (markPrice - ind.ema20) / ind.ema20 },
      guardrail: { allowed: true, blockedBy: null, costEstimate: null, expectedProfit: null },
    });

    console.log(`[SHORTLAB] OPENED SHORT ${symbol} @ ${entryPrice.toFixed(6)} | ${mode} | SL=${stopLossPrice.toFixed(6)} | margin=$${margin}`);

    notifyOpenPosition({
      strategy: "intel",
      version: "shortlab",
      side: "SHORT",
      symbol,
      entryPrice,
      size: qty,
      signal: `${mode} / ${reason}`,
      timestamp: new Date().toISOString(),
      tradeId: trade.id,
      positionId: position.id,
    }).catch(() => {});
  }

  async checkExits(prices: Map<string, number>): Promise<void> {
    if (this.isPaused && !this.autoEnabled) return;
    if (!this.initialized) await this.initialize();

    for (const [symbol, position] of Array.from(this.positions.entries())) {
      const price = prices.get(symbol);
      if (!price) continue;

      const klines = this.klineCache.get(symbol);
      if (!klines || klines.length < 30) continue;

      const ind = this.calculateIndicators(klines);
      if (!ind) continue;

      const { ema10, ema20, close, demandLow, candleTime } = ind;
      position.exitPlan.ema10 = ema10;
      position.exitPlan.ema20 = ema20;

      if (position.exitPlan.lastActionCandleTime === candleTime) continue;

      if (price >= position.stopLossPrice) {
        await this.closePosition(symbol, position.qtyRemaining, price, "CLOSE_STOP", `SL hit: price=${price.toFixed(6)} >= stop=${position.stopLossPrice.toFixed(6)} [${position.id}]`);
        continue;
      }

      const barsHeld = Math.floor((candleTime - position.exitPlan.openCandleTime) / (30 * 60 * 1000));
      position.exitPlan.barsHeld = barsHeld;

      if (this.settings.enableTimeStop && barsHeld >= this.settings.timeStopBars && !position.exitPlan.tp1Done) {
        const closeQty = position.qtyRemaining * 0.5;
        await this.closePosition(symbol, closeQty, price, "CLOSE_TIME", `TimeStop: ${barsHeld} bars, no TP1 [${position.id}]`);
        position.exitPlan.lastActionCandleTime = candleTime;
        continue;
      }

      const demandZone = demandLow * (1 + this.settings.demandZoneBuffer);

      if (!position.exitPlan.tp1Done) {
        const touchEma20 = close >= ema20;
        const touchDemand = close <= demandZone;

        if (touchEma20 || touchDemand) {
          const tp1Qty = position.exitPlan.originalQty * 0.5;
          const triggerReason = touchDemand ? `demand=${demandLow.toFixed(6)}` : `EMA20=${ema20.toFixed(6)}`;
          await this.closePosition(symbol, tp1Qty, price, "CLOSE_TP1", `TP1: 50% @ ${price.toFixed(6)}, ${triggerReason} [${position.id}]`);
          position.exitPlan.tp1Done = true;
          position.exitPlan.lastActionCandleTime = candleTime;
          continue;
        }
      }

      if (position.exitPlan.tp1Done && !position.exitPlan.tp2Done) {
        const touchDemand = close <= demandZone;

        if (touchDemand) {
          const tp2Qty = position.exitPlan.originalQty * 0.3;
          await this.closePosition(symbol, tp2Qty, price, "CLOSE_TP2", `TP2: 30% @ ${price.toFixed(6)}, demand=${demandLow.toFixed(6)} [${position.id}]`);
          position.exitPlan.tp2Done = true;
          position.exitPlan.runnerMode = true;
          position.exitPlan.lastActionCandleTime = candleTime;
          continue;
        }
      }

      if (position.exitPlan.runnerMode && position.qtyRemaining > 0) {
        if (position.exitFlags?.didRUNNER) continue;

        const RUNNER_COOLDOWN_BARS = 5;
        const lastRunnerCandle = position.exitPlan.lastRunnerCandleTime || 0;
        const barsSinceRunner = lastRunnerCandle > 0
          ? Math.floor((candleTime - lastRunnerCandle) / (30 * 60 * 1000))
          : RUNNER_COOLDOWN_BARS + 1;
        if (barsSinceRunner < RUNNER_COOLDOWN_BARS) continue;

        if (close > ema20) {
          position.exitPlan.lastRunnerCandleTime = candleTime;
          await this.closePosition(symbol, position.qtyRemaining, price, "CLOSE_RUNNER", `Runner exit: close=${close.toFixed(6)} > EMA20=${ema20.toFixed(6)} [${position.id}]`);
          position.exitPlan.lastActionCandleTime = candleTime;
          continue;
        }

        if (close > ema10) {
          position.exitPlan.lastRunnerCandleTime = candleTime;
          await this.closePosition(symbol, position.qtyRemaining, price, "CLOSE_RUNNER", `Runner exit: close=${close.toFixed(6)} > EMA10=${ema10.toFixed(6)} [${position.id}]`);
          position.exitPlan.lastActionCandleTime = candleTime;
          continue;
        }
      }

      this.updatePositionPnl(position, price);
    }
  }

  private updatePositionPnl(position: ShortLabPosition, markPrice: number): void {
    position.markPrice = markPrice;
    const priceDiff = position.entryPrice - markPrice;
    position.unrealizedPnl = priceDiff * position.qtyRemaining;
    position.unrealizedPnlPercent = (priceDiff / position.entryPrice) * 100 * position.leverage;
  }

  private requestClose(
    position: ShortLabPosition,
    symbol: string,
    actionType: string,
    qtyToClose: number,
  ): { allowed: boolean; reason: string } {
    if (!position.id) {
      console.error(`[SHORTLAB] MISSING_POSITION_ID_CLOSE_BLOCKED: ${symbol} ${actionType}`);
      logTradeEvent({
        symbol, actionType: "MISSING_POSITION_ID_CLOSE_BLOCKED", account: "shortlab",
        side: "SHORT", positionId: "MISSING", qty: qtyToClose, notional: 0, partialNotionalUsd: 0,
        entryPrice: position.entryPrice, entryMark: position.entryPrice,
        price: position.markPrice, mark: position.markPrice, fee: 0,
        slippagePct: 0, tpMovePct: 0, estimatedCostUsd: 0, expectedProfitUsd: 0,
        realizedPnl: null, unrealizedPnl: 0,
        reason: `MISSING_POSITION_ID_CLOSE_BLOCKED: ${actionType}`,
        mode: position.entryMode,
        indicators: { ema10: position.exitPlan.ema10, ema20: position.exitPlan.ema20, rsi: 0, dist20: 0 },
        guardrail: { allowed: false, blockedBy: "MISSING_POSITION_ID", costEstimate: null, expectedProfit: null },
      });
      return { allowed: false, reason: "MISSING_POSITION_ID" };
    }

    if (position.status === "CLOSED") {
      console.log(`[SHORTLAB] ${symbol}: BLOCKED ${actionType} - position CLOSED [${position.id}]`);
      return { allowed: false, reason: `Position ${position.id} already CLOSED` };
    }
    if (position.status === "CLOSING") {
      console.log(`[SHORTLAB] ${symbol}: BLOCKED ${actionType} - position CLOSING [${position.id}]`);
      return { allowed: false, reason: `Position ${position.id} already CLOSING` };
    }
    if (position.qtyRemaining <= 0) {
      console.log(`[SHORTLAB] ${symbol}: BLOCKED ${actionType} - qtyRemaining=0 [${position.id}]`);
      return { allowed: false, reason: `Position ${position.id} qtyRemaining=0` };
    }

    if (position.exitFlags?.didSTOP) {
      console.log(`[SHORTLAB] ${symbol}: BLOCKED ${actionType} - didSTOP=true [${position.id}]`);
      return { allowed: false, reason: `Position ${position.id} already stopped` };
    }

    if (actionType === "CLOSE_STALL" && position.exitFlags?.didSTALL) {
      return { allowed: false, reason: `Position ${position.id} already stalled` };
    }

    return { allowed: true, reason: "OK" };
  }

  private async closePosition(
    symbol: string,
    qty: number,
    markPrice: number,
    action: string,
    reason: string
  ): Promise<void> {
    const position = this.positions.get(symbol);
    if (!position) return;

    const rc = this.requestClose(position, symbol, action, qty);
    if (!rc.allowed) return;

    if (action === "CLOSE_STOP") {
      position.status = "CLOSING";
    }

    const closingQty = Math.min(qty, position.qtyRemaining);
    const estimatedNotional = closingQty * markPrice;

    const guardResult = tryClose(position.id, symbol, action, {
      symbol, positionId: position.id, action: "CLOSE", tpLevel: action.replace("CLOSE_", ""),
      entryPrice: position.entryPrice, exitPrice: markPrice, qty: closingQty,
      feeRate: this.settings.feeRate, side: "SHORT",
    });

    if (!guardResult.allowed) {
      console.log(`[SHORTLAB] ${symbol}: ${action} blocked - ${guardResult.reason}`);
      logTradeEvent({
        symbol, actionType: `${action}_BLOCKED`, account: "shortlab",
        reason: guardResult.reason, positionId: position.id,
        entryPrice: position.entryPrice, entryMark: position.entryPrice,
        price: markPrice, mark: markPrice, qty: closingQty,
        partialNotionalUsd: estimatedNotional,
        tpMovePct: guardResult.tpMovePct, estimatedCostUsd: guardResult.estimatedCostUsd,
        expectedProfitUsd: guardResult.expectedProfitUsd,
        side: "SHORT",
        indicators: { ema10: position.exitPlan.ema10, ema20: position.exitPlan.ema20, rsi: 0, dist20: 0 },
        guardrail: { allowed: false, blockedBy: guardResult.reason, costEstimate: guardResult.estimatedCostUsd, expectedProfit: guardResult.expectedProfitUsd },
      });
      return;
    }

    const { price: exitPrice, slippagePct } = await getExecutionPrice(symbol, "BUY", estimatedNotional, markPrice);

    const notional = closingQty * exitPrice;
    const fee = notional * this.settings.feeRate;

    const priceDiff = position.entryPrice - exitPrice;
    const pnl = priceDiff * closingQty - fee;

    const marginReturn = position.marginUsed * (closingQty / position.qty);
    this.cash += marginReturn + pnl;
    this.realizedPnl += pnl;
    this.totalFees += fee;

    position.qtyRemaining -= closingQty;
    this.tradeCounter++;

    const trade: ShortLabTrade = {
      id: `sl-trade-${this.tradeCounter}`,
      timestamp: Date.now(),
      symbol,
      action,
      price: exitPrice,
      qty: closingQty,
      notional,
      fee,
      pnl,
      reason: `${reason} | slippage=${slippagePct.toFixed(3)}%`,
    };
    this.trades.push(trade);

    if (pnl > 0) this.winningTrades++;
    this.totalClosedTrades++;

    await this.saveTrade(trade);

    const tpMovePct = computeTpMovePct(position.entryPrice, exitPrice, "SHORT");

    const absSlipPct = Math.abs(slippagePct);
    const slCloseCashDelta = marginReturn + pnl;
    recordCloseResult(symbol, position.id, action, pnl, absSlipPct);
    logTradeEvent({
      symbol, actionType: action, account: "shortlab",
      side: "SHORT", positionId: position.id, qty: closingQty,
      notional, partialNotionalUsd: notional,
      entryPrice: position.entryPrice, entryMark: position.entryPrice,
      price: exitPrice, mark: markPrice, fee,
      slippagePct: absSlipPct, tpMovePct,
      estimatedCostUsd: notional * (this.settings.feeRate * 2 + 0.002 * 2),
      expectedProfitUsd: (position.entryPrice - exitPrice) * closingQty,
      realizedPnl: pnl, unrealizedPnl: position.unrealizedPnl,
      cashDeltaUsd: slCloseCashDelta,
      reason, mode: position.entryMode,
      indicators: { ema10: position.exitPlan.ema10, ema20: position.exitPlan.ema20, rsi: 0, dist20: 0 },
      guardrail: { allowed: true, blockedBy: null, costEstimate: notional * (this.settings.feeRate * 2 + 0.002 * 2), expectedProfit: (position.entryPrice - exitPrice) * closingQty },
    });

    const isFull = position.qtyRemaining <= 0.00001;

    if (isFull) {
      position.qtyRemaining = 0;
      position.status = "CLOSED";
      position.closedAt = Date.now();
      if (!position.exitFlags) position.exitFlags = {};
      if (action === "CLOSE_STOP") position.exitFlags.didSTOP = true;
      else if (action === "CLOSE_RUNNER") position.exitFlags.didRUNNER = true;
      else if (action === "CLOSE_TIME") position.exitFlags.didTIME = true;
      this.positions.delete(symbol);
      await db.delete(shortLabPositions).where(eq(shortLabPositions.symbol, symbol));
      console.log(`[SHORTLAB] CLOSED ${symbol} | ${action} [${position.id}] | decisionMark=${markPrice.toFixed(6)}, fillPrice=${exitPrice.toFixed(6)}, slip=${slippagePct.toFixed(3)}%, PnL=$${pnl.toFixed(2)}`);
    } else {
      if (!position.exitFlags) position.exitFlags = {};
      if (action === "CLOSE_TP1") position.exitFlags.didTP1 = true;
      else if (action === "CLOSE_TP2") position.exitFlags.didTP2 = true;
      else if (action === "CLOSE_STALL") position.exitFlags.didSTALL = true;
      await this.savePosition(position);
      console.log(`[SHORTLAB] PARTIAL ${symbol} | ${action} [${position.id}] | qty=${closingQty.toFixed(4)} | decisionMark=${markPrice.toFixed(6)}, fillPrice=${exitPrice.toFixed(6)}, slip=${slippagePct.toFixed(3)}%, PnL=$${pnl.toFixed(2)}`);
    }

    notifyClosePosition({
      strategy: "intel", version: "shortlab", side: "SHORT", symbol,
      entryPrice: position.entryPrice, exitPrice, size: closingQty,
      pnl, reason, closeType: isFull ? "FULL" : action.replace("CLOSE_", ""),
      timestamp: new Date().toISOString(), tradeId: trade.id, positionId: position.id,
    }).catch(() => {});

    this.scheduleSave();
  }

  async closeAll(prices: Map<string, number>): Promise<void> {
    for (const [symbol, position] of Array.from(this.positions.entries())) {
      const price = prices.get(symbol) || position.markPrice;
      await this.closePosition(symbol, position.qtyRemaining, price, "CLOSE_MANUAL", "Manual close all");
    }
  }

  async updateMarkPrices(prices: Map<string, number>): Promise<void> {
    for (const [symbol, position] of Array.from(this.positions.entries())) {
      const price = prices.get(symbol);
      if (price) {
        this.updatePositionPnl(position, price);
      }
    }
  }

  private async savePosition(position: ShortLabPosition): Promise<void> {
    try {
      const posData: InsertShortLabPosition = {
        visibleId: position.id,
        symbol: position.symbol,
        entryPrice: position.entryPrice,
        markPrice: position.markPrice,
        qty: position.qty,
        qtyRemaining: position.qtyRemaining,
        notional: position.notional,
        leverage: position.leverage,
        marginUsed: position.marginUsed,
        unrealizedPnl: position.unrealizedPnl,
        unrealizedPnlPercent: position.unrealizedPnlPercent,
        stopLossPrice: position.stopLossPrice,
        openedAt: position.openedAt,
        signalReason: position.signalReason,
        entryMode: position.entryMode,
        exitPlan: position.exitPlan,
      };

      const existing = await db.select().from(shortLabPositions).where(eq(shortLabPositions.symbol, position.symbol));
      if (existing.length > 0) {
        await db.update(shortLabPositions).set(posData).where(eq(shortLabPositions.symbol, position.symbol));
      } else {
        await db.insert(shortLabPositions).values(posData);
      }
    } catch (error) {
      console.error("[SHORTLAB] Failed to save position:", error);
    }
  }

  private async saveTrade(trade: ShortLabTrade): Promise<void> {
    try {
      const tradeData: InsertShortLabTrade = {
        visibleId: trade.id,
        timestamp: trade.timestamp,
        symbol: trade.symbol,
        action: trade.action,
        price: trade.price,
        qty: trade.qty,
        notional: trade.notional,
        fee: trade.fee,
        pnl: trade.pnl,
        reason: trade.reason,
      };
      await db.insert(shortLabTrades).values(tradeData);
    } catch (error) {
      console.error("[SHORTLAB] Failed to save trade:", error);
    }
  }

  getPositionSymbols(): string[] {
    return Array.from(this.positions.keys());
  }

  getState(): ShortLabState {
    const unrealizedPnl = Array.from(this.positions.values())
      .reduce((sum, p) => sum + p.unrealizedPnl, 0);
    const equity = this.cash + unrealizedPnl +
      Array.from(this.positions.values()).reduce((sum, p) => sum + p.marginUsed * (p.qtyRemaining / p.qty), 0);

    const regimesObj: Record<string, BiRegimeInfo> = {};
    for (const [symbol, info] of Array.from(this.regimeCache.entries())) {
      regimesObj[symbol] = info;
    }

    return {
      equity,
      cash: this.cash,
      unrealizedPnl,
      realizedPnl: this.realizedPnl,
      totalFees: this.totalFees,
      positions: Array.from(this.positions.values()),
      trades: this.trades.slice(-200),
      isPaused: this.isPaused,
      autoEnabled: this.autoEnabled,
      winRate: this.totalClosedTrades > 0 ? this.winningTrades / this.totalClosedTrades : 0,
      totalTrades: this.totalClosedTrades,
      winningTrades: this.winningTrades,
      settings: this.settings,
      regimes: regimesObj,
    };
  }

  setKlines(symbol: string, klines: Kline[]): void {
    this.klineCache.set(symbol, klines);
  }
}

export const shortLabEngine = new ShortLabEngine();
