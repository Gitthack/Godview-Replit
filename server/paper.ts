import { config } from "./config";
import { getKlines } from "./binance";
import type { 
  Position, 
  Trade, 
  PaperAccountState, 
  PaperSettings, 
  SignalColor,
  ExitPlanState,
  Kline
} from "@shared/schema";

interface SignalTriggerState {
  lastTriggeredAt: number;
  lastCandleTime: number;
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

function findPeakHigh(klines: Kline[], lookback: number): number {
  const relevantKlines = klines.slice(-lookback - 1, -1);
  if (relevantKlines.length === 0) return 0;
  return Math.max(...relevantKlines.map(k => k.high));
}

class PaperTradingEngine {
  private equity: number;
  private cash: number;
  private realizedPnl: number = 0;
  private positions: Map<string, Position> = new Map();
  private trades: Trade[] = [];
  private winningTrades: number = 0;
  private totalClosedTrades: number = 0;
  private isPaused: boolean = false;
  private settings: PaperSettings;
  private signalTriggers: Map<string, SignalTriggerState> = new Map();
  private tradeCounter: number = 0;
  private klineCache: Map<string, Kline[]> = new Map();

  constructor() {
    this.settings = { ...config.paper };
    this.equity = this.settings.initialEquityUSDT;
    this.cash = this.settings.initialEquityUSDT;
  }

  getState(): PaperAccountState {
    let unrealizedPnl = 0;
    const positionsArray = Array.from(this.positions.values());
    for (const pos of positionsArray) {
      unrealizedPnl += pos.unrealizedPnl;
    }

    return {
      equity: this.cash + unrealizedPnl,
      cash: this.cash,
      unrealizedPnl,
      realizedPnl: this.realizedPnl,
      openPositionsCount: this.positions.size,
      winRate: this.totalClosedTrades > 0 ? this.winningTrades / this.totalClosedTrades : 0,
      totalTrades: this.totalClosedTrades,
      winningTrades: this.winningTrades,
      positions: Array.from(this.positions.values()),
      trades: this.trades.slice(-200),
      isPaused: this.isPaused,
    };
  }

  getSettings(): PaperSettings {
    return { ...this.settings };
  }

  updateSettings(newSettings: Partial<PaperSettings>): void {
    this.settings = { ...this.settings, ...newSettings };
  }

  reset(): void {
    this.equity = this.settings.initialEquityUSDT;
    this.cash = this.settings.initialEquityUSDT;
    this.realizedPnl = 0;
    this.positions.clear();
    this.trades = [];
    this.winningTrades = 0;
    this.totalClosedTrades = 0;
    this.signalTriggers.clear();
    this.tradeCounter = 0;
    this.klineCache.clear();
  }

  togglePause(): boolean {
    this.isPaused = !this.isPaused;
    return this.isPaused;
  }

  private canTriggerSignal(symbol: string, candleTime: number): boolean {
    const state = this.signalTriggers.get(symbol);
    const now = Date.now();

    if (!state) return true;
    if (state.lastCandleTime === candleTime) return false;
    if (now - state.lastTriggeredAt < config.signalCooldownMs) return false;

    return true;
  }

  private recordSignalTrigger(symbol: string, candleTime: number): void {
    this.signalTriggers.set(symbol, {
      lastTriggeredAt: Date.now(),
      lastCandleTime: candleTime,
    });
  }

  async processSignal(
    symbol: string,
    signalColor: SignalColor,
    currentPrice: number,
    avgAmplitude: number,
    candleTime: number,
    klines?: Kline[]
  ): Promise<void> {
    if (this.isPaused) return;

    if (klines) {
      this.klineCache.set(symbol, klines);
    }

    const existingPosition = this.positions.get(symbol);

    if (signalColor === "RED" && existingPosition) {
      await this.closePositionFull(symbol, currentPrice, "Overheat signal - forced exit (RED)");
      return;
    }

    if (existingPosition) {
      await this.processExitPlan(symbol, currentPrice, candleTime);
      return;
    }

    const shouldTrigger =
      (this.settings.tradeOnSignal === "CONFIRM" && signalColor === "YELLOW") ||
      (this.settings.tradeOnSignal === "READY" && (signalColor === "GREEN" || signalColor === "YELLOW"));

    if (!shouldTrigger) return;
    if (!this.canTriggerSignal(symbol, candleTime)) return;
    if (this.positions.size >= this.settings.maxOpenPositions) return;

    await this.openPosition(symbol, currentPrice, avgAmplitude, signalColor, klines);
    this.recordSignalTrigger(symbol, candleTime);
  }

  private async processExitPlan(symbol: string, currentPrice: number, candleTime: number): Promise<void> {
    const position = this.positions.get(symbol);
    if (!position || position.qtyRemaining <= 0) return;

    const klines = this.klineCache.get(symbol);
    const minKlines = Math.min(30, this.settings.exitPlan.lookbackPeak / 3);
    if (!klines || klines.length < minKlines) {
      console.warn(`[PAPER] Exit plan skipped for ${symbol}: only ${klines?.length || 0} klines (need ${minKlines})`);
      return;
    }

    const ep = this.settings.exitPlan;
    const state = position.exitPlan;

    if (state.lastActionCandleTime === candleTime) return;

    const closes = klines.map(k => k.close);
    const ema10 = calculateEMA(closes, 10);
    const ema20 = calculateEMA(closes, 20);
    const peakHigh = findPeakHigh(klines, ep.lookbackPeak);
    const lastKline = klines[klines.length - 1];
    const lastClose = lastKline.close;

    state.ema10 = ema10;
    state.ema20 = ema20;
    state.peakHigh = peakHigh;

    state.recentCloses.push(lastClose);
    if (state.recentCloses.length > 10) {
      state.recentCloses.shift();
    }

    if (currentPrice <= position.stopLossPrice) {
      await this.closePositionFull(symbol, position.stopLossPrice, 
        `Stop loss hit: mark=${currentPrice.toFixed(6)} <= SL=${position.stopLossPrice.toFixed(6)}`);
      return;
    }

    const peakZoneThreshold = peakHigh * (1 - ep.peakZoneBuffer);
    const inPeakZone = currentPrice >= peakZoneThreshold;

    if (!state.tp1Done && inPeakZone) {
      const sellQty = position.qtyRemaining * ep.tp1SellPct;
      if (sellQty >= ep.minQty) {
        await this.closePositionPartial(symbol, currentPrice, sellQty,
          `TP1: touched peak zone. mark=${currentPrice.toFixed(6)} >= peakHigh*(1-${ep.peakZoneBuffer*100}%)=${peakZoneThreshold.toFixed(6)}, peakHigh=${peakHigh.toFixed(6)}`);
        state.tp1Done = true;
        state.runnerMode = true;
        state.peakZonePrice = peakHigh;
        state.peakZoneTime = candleTime;
        state.lastActionCandleTime = candleTime;
        return;
      }
    }

    const belowEma20 = lastClose < ema20;
    if (belowEma20) {
      state.stallCount++;
    } else {
      state.stallCount = 0;
    }

    if (!state.stallDone && state.stallCount >= ep.stallBars && position.unrealizedPnl > 0) {
      const sellQty = position.qtyRemaining * ep.stallExitPct;
      const recentClosesStr = state.recentCloses.slice(-ep.stallBars).map(c => c.toFixed(4)).join(", ");
      if (sellQty >= ep.minQty) {
        await this.closePositionPartial(symbol, currentPrice, sellQty,
          `STALL: ${ep.stallBars} bars close below EMA20. EMA20=${ema20.toFixed(6)}, closes=[${recentClosesStr}]`);
        state.stallDone = true;
        state.lastActionCandleTime = candleTime;
        return;
      } else if (position.qtyRemaining > 0) {
        await this.closePositionFull(symbol, currentPrice,
          `STALL EXIT (full): remaining qty too small. EMA20=${ema20.toFixed(6)}`);
        return;
      }
    }

    if (state.tp1Done && !state.tp2Done) {
      const emaRetestThreshold = ema20 * (1 + ep.emaRetestBand);
      const retestHeld = lastKline.low <= emaRetestThreshold && lastClose >= ema20;
      
      if (retestHeld && !state.retestTime) {
        state.retestTime = candleTime;
      }

      if (state.retestTime && state.peakZoneTime) {
        const barsSinceRetest = Math.floor((candleTime - state.retestTime) / (30 * 60 * 1000));
        if (barsSinceRetest <= ep.nextTouchWindowBars && inPeakZone) {
          const sellQty = position.qtyRemaining * ep.tp2SellPct;
          if (sellQty >= ep.minQty) {
            await this.closePositionPartial(symbol, currentPrice, sellQty,
              `TP2: EMA20 retest held + second peak touch. mark=${currentPrice.toFixed(6)}, EMA20=${ema20.toFixed(6)}`);
            state.tp2Done = true;
            state.lastActionCandleTime = candleTime;
            return;
          }
        }
      }
    }

    if (state.runnerMode && position.qtyRemaining > 0) {
      if (lastClose < ema20) {
        await this.closePositionFull(symbol, currentPrice,
          `RUNNER: close < EMA20 hard exit. close=${lastClose.toFixed(6)}, EMA20=${ema20.toFixed(6)}`);
        return;
      }

      if (lastClose < ema10) {
        const prevKline = klines[klines.length - 2];
        if (prevKline && prevKline.close < ema10) {
          await this.closePositionFull(symbol, currentPrice,
            `RUNNER: close < EMA10 confirmed. close=${lastClose.toFixed(6)}, prevClose=${prevKline.close.toFixed(6)}, EMA10=${ema10.toFixed(6)}`);
          return;
        }
      }
    }
  }

  private async openPosition(
    symbol: string,
    entryPrice: number,
    avgAmplitude: number,
    signalColor: SignalColor,
    klines?: Kline[]
  ): Promise<void> {
    const capitalForTrade = this.settings.capitalPerTrade;
    if (this.cash < capitalForTrade) {
      console.log(`[PAPER] Skip ${symbol}: insufficient cash ($${this.cash.toFixed(2)} < $${capitalForTrade})`);
      return;
    }

    const stopDistancePct = Math.max(avgAmplitude * 2, this.settings.minStopLossPct);
    const takeProfitPct = stopDistancePct * this.settings.takeProfitRR;

    const positionNotional = capitalForTrade * this.settings.leverage;
    const marginRequired = capitalForTrade;
    
    if (marginRequired > this.cash) return;

    const qty = positionNotional / entryPrice;
    const actualNotional = qty * entryPrice;
    const fee = actualNotional * this.settings.feeRate;

    if (marginRequired + fee > this.cash) return;

    this.cash -= marginRequired + fee;

    const closes = klines?.map(k => k.close) || [];
    const ema10 = calculateEMA(closes, 10);
    const ema20 = calculateEMA(closes, 20);
    const peakHigh = klines ? findPeakHigh(klines, this.settings.exitPlan.lookbackPeak) : entryPrice * 1.1;

    const exitPlanState: ExitPlanState = {
      tp1Done: false,
      tp2Done: false,
      stallDone: false,
      runnerMode: false,
      peakHigh,
      peakZonePrice: null,
      peakZoneTime: null,
      retestTime: null,
      stallCount: 0,
      lastActionCandleTime: 0,
      lastKlineUpdateMs: Date.now(),
      ema10,
      ema20,
      recentCloses: closes.slice(-10),
    };

    const position: Position = {
      id: `pos-${++this.tradeCounter}`,
      symbol,
      side: "LONG",
      entryPrice,
      markPrice: entryPrice,
      qty,
      qtyRemaining: qty,
      notional: actualNotional,
      leverage: this.settings.leverage,
      unrealizedPnl: 0,
      unrealizedPnlPercent: 0,
      stopLossPrice: entryPrice * (1 - stopDistancePct),
      takeProfitPrice: entryPrice * (1 + takeProfitPct),
      openedAt: Date.now(),
      signalReason: signalColor === "YELLOW" ? "Confirm signal" : "Ready signal",
      exitPlan: exitPlanState,
    };

    this.positions.set(symbol, position);

    const trade: Trade = {
      id: `trade-${this.tradeCounter}`,
      timestamp: Date.now(),
      symbol,
      action: "OPEN",
      price: entryPrice,
      qty,
      notional: actualNotional,
      fee,
      pnl: null,
      reason: `${position.signalReason} | Capital: $${capitalForTrade.toFixed(2)} | peakHigh: ${peakHigh.toFixed(6)}`,
    };

    this.trades.push(trade);
    console.log(`[PAPER] Opened ${symbol}: qty=${qty.toFixed(6)}, entry=${entryPrice.toFixed(6)}, capital=$${capitalForTrade.toFixed(2)}`);
  }

  private async closePositionPartial(symbol: string, exitPrice: number, sellQty: number, reason: string): Promise<void> {
    const position = this.positions.get(symbol);
    if (!position) return;

    const actualSellQty = Math.min(sellQty, position.qtyRemaining);
    if (actualSellQty <= 0) return;

    const pnl = (exitPrice - position.entryPrice) * actualSellQty;
    const fee = actualSellQty * exitPrice * this.settings.feeRate;
    const netPnl = pnl - fee;

    const proportionSold = actualSellQty / position.qty;
    const marginReleased = (position.notional / position.leverage) * proportionSold;
    
    this.cash += marginReleased + netPnl;
    this.realizedPnl += netPnl;

    position.qtyRemaining -= actualSellQty;

    const trade: Trade = {
      id: `trade-${++this.tradeCounter}`,
      timestamp: Date.now(),
      symbol,
      action: "CLOSE_PARTIAL",
      price: exitPrice,
      qty: actualSellQty,
      notional: actualSellQty * exitPrice,
      fee,
      pnl: netPnl,
      reason,
    };

    this.trades.push(trade);
    console.log(`[PAPER] Partial close ${symbol}: qty=${actualSellQty.toFixed(6)}, price=${exitPrice.toFixed(6)}, pnl=${netPnl.toFixed(2)}, reason=${reason.substring(0, 50)}...`);

    if (position.qtyRemaining <= this.settings.exitPlan.minQty) {
      await this.closePositionFull(symbol, exitPrice, "Remaining qty below minimum - full exit");
    }
  }

  private async closePositionFull(symbol: string, exitPrice: number, reason: string): Promise<void> {
    const position = this.positions.get(symbol);
    if (!position) return;

    const remainingQty = position.qtyRemaining;
    if (remainingQty <= 0) {
      this.positions.delete(symbol);
      return;
    }

    const pnl = (exitPrice - position.entryPrice) * remainingQty;
    const fee = remainingQty * exitPrice * this.settings.feeRate;
    const netPnl = pnl - fee;

    const proportionRemaining = remainingQty / position.qty;
    const marginReleased = (position.notional / position.leverage) * proportionRemaining;
    
    this.cash += marginReleased + netPnl;
    this.realizedPnl += netPnl;

    this.totalClosedTrades++;
    
    const totalPnl = (exitPrice - position.entryPrice) * position.qty;
    if (totalPnl > 0) this.winningTrades++;

    const trade: Trade = {
      id: `trade-${++this.tradeCounter}`,
      timestamp: Date.now(),
      symbol,
      action: "CLOSE",
      price: exitPrice,
      qty: remainingQty,
      notional: remainingQty * exitPrice,
      fee,
      pnl: netPnl,
      reason,
    };

    this.trades.push(trade);
    this.positions.delete(symbol);
    this.klineCache.delete(symbol);
    
    console.log(`[PAPER] Full close ${symbol}: qty=${remainingQty.toFixed(6)}, price=${exitPrice.toFixed(6)}, pnl=${netPnl.toFixed(2)}, reason=${reason.substring(0, 50)}...`);
  }

  async updateMarkPrices(prices: Map<string, string>): Promise<void> {
    const entries = Array.from(this.positions.entries());
    const now = Date.now();
    for (const [symbol, position] of entries) {
      const markPriceStr = prices.get(symbol);
      if (!markPriceStr) continue;

      const markPrice = parseFloat(markPriceStr);
      
      const lastKlineUpdate = position.exitPlan.lastKlineUpdateMs;
      const timeSinceKlineUpdate = now - lastKlineUpdate;
      if (timeSinceKlineUpdate < 8000) {
        continue;
      }
      
      position.markPrice = markPrice;
      position.unrealizedPnl = (markPrice - position.entryPrice) * position.qtyRemaining;
      position.unrealizedPnlPercent = ((markPrice - position.entryPrice) / position.entryPrice) * 100;
    }
  }

  async updateKlinesAndProcess(symbol: string, klines: Kline[], signalColor: SignalColor): Promise<void> {
    if (this.isPaused) return;
    
    this.klineCache.set(symbol, klines);
    
    const position = this.positions.get(symbol);
    if (!position) return;

    const lastKline = klines[klines.length - 1];
    if (!lastKline) return;

    const currentPrice = lastKline.close;
    
    position.markPrice = currentPrice;
    position.unrealizedPnl = (currentPrice - position.entryPrice) * position.qtyRemaining;
    position.unrealizedPnlPercent = ((currentPrice - position.entryPrice) / position.entryPrice) * 100;
    position.exitPlan.lastKlineUpdateMs = Date.now();

    await this.processExitPlan(symbol, currentPrice, lastKline.openTime);
  }

  async processExitWithCachedData(symbol: string): Promise<void> {
    if (this.isPaused) return;
    
    const position = this.positions.get(symbol);
    if (!position) return;

    const klines = this.klineCache.get(symbol);
    if (!klines || klines.length === 0) {
      console.warn(`[PAPER] No cached klines for fallback on ${symbol}`);
      return;
    }

    const lastKline = klines[klines.length - 1];
    const currentPrice = position.markPrice || lastKline.close;
    
    console.log(`[PAPER] Fallback exit processing for ${symbol} with cached klines (${klines.length} bars), price=${currentPrice.toFixed(6)}`);
    
    await this.processExitPlan(symbol, currentPrice, lastKline.openTime);
  }

  getPositionSymbols(): string[] {
    return Array.from(this.positions.keys());
  }

  hasPosition(symbol: string): boolean {
    return this.positions.has(symbol);
  }
}

export const paperEngine = new PaperTradingEngine();
