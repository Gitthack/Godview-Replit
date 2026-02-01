import { db } from "./db";
import { eq } from "drizzle-orm";
import { getExecutionPrice } from "./binance";
import { 
  paperBiTrades, 
  paperBiPositions, 
  paperBiAccountState,
  type InsertPaperBiTrade,
  type InsertPaperBiPosition,
  type PaperBiPosition,
  type PaperBiTrade,
  type PaperBiState,
  type BiRegime,
  type BiRegimeInfo,
  type BiSide,
  type BiEntryMode,
  type BiExitPlanState,
  type Kline
} from "@shared/schema";

interface SignalTriggerState {
  lastTriggeredAt: number;
  lastCandleTime: number;
}

interface WatchState {
  symbol: string;
  side: BiSide;
  startCandleTime: number;
  expireCandleTime: number;
  retestSeen: boolean;
}

// SHORT S1 Watch State - waiting for next candle confirmation
interface ShortS1Watch {
  symbol: string;
  startCandleTime: number;
  peakHigh: number;
  rejectCandleRsi: number;
  ema10AtReject: number;
  ema20AtReject: number;
  expireCandleTime: number;
}

// SHORT S2 Watch State - waiting for retest fail
interface ShortS2Watch {
  symbol: string;
  breakdownCandleTime: number;
  ema20AtBreakdown: number;
  expireCandleTime: number;
  retestSeen: boolean;
}

// SHORT strategy config
const SHORT_CONFIG = {
  peakZoneBuffer: 0.006,       // 0.6% peak zone buffer
  rejectWickBody: 1.5,         // min upper wick / body ratio for rejection
  shortRetestBand: 0.002,      // 0.2% band for retest detection
  rsiRejectLevel: 60,          // RSI must cross below this for S1
  maxDownDist20S1: -0.06,      // max priceDistance20 for S1 (block chase)
  maxDownDist20S2: -0.08,      // max priceDistance20 for S2
  minRsiS2: 28,                // min RSI for S2 entry
  breakdownVolRatio: 1.2,      // min volume ratio for breakdown
  tp1Pct: 0.5,                 // TP1 closes 50%
  tp2Pct: 0.3,                 // TP2 closes 30%  
  runnerPct: 0.2,              // Runner is 20%
  timeStopBars: 12,            // Time stop after 12 bars
  stopBuffer: 0.004,           // 0.4% buffer above structure for stop
  demandZoneBuffer: 0.006,     // 0.6% demand zone buffer
  cooldownMs: 60000,           // 60s cooldown
};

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

interface PaperBiSettings {
  initialCapital: number;
  marginPerTrade: number;
  leverage: number;
  maxPositions: number;
  stopLossPct: number;
}

class PaperBiEngine {
  private static readonly FEE_RATE = 0.0004;
  private static readonly COOLDOWN_MS = 60000;
  private static readonly DEFAULT_SETTINGS: PaperBiSettings = {
    initialCapital: 1000,
    marginPerTrade: 200,
    leverage: 15,
    maxPositions: 1,
    stopLossPct: 0.03,
  };

  private settings: PaperBiSettings;
  private cash: number;
  private realizedPnl: number = 0;
  private totalFees: number = 0;
  private positions: Map<string, PaperBiPosition> = new Map();
  private trades: PaperBiTrade[] = [];
  private winningTrades: number = 0;
  private totalClosedTrades: number = 0;
  private isPaused: boolean = false;
  private signalTriggers: Map<string, SignalTriggerState> = new Map();
  private watches: Map<string, WatchState> = new Map();
  private shortS1Watches: Map<string, ShortS1Watch> = new Map();
  private shortS2Watches: Map<string, ShortS2Watch> = new Map();
  private tradeCounter: number = 0;
  private klineCache: Map<string, Kline[]> = new Map();
  private regimeCache: Map<string, BiRegimeInfo> = new Map();
  private initialized: boolean = false;
  private saveDebounce: NodeJS.Timeout | null = null;

  constructor() {
    this.settings = { ...PaperBiEngine.DEFAULT_SETTINGS };
    this.cash = this.settings.initialCapital;
  }

  async initialize(): Promise<void> {
    if (this.initialized) return;
    
    try {
      const accountStates = await db.select().from(paperBiAccountState).limit(1);
      
      if (accountStates.length > 0) {
        const state = accountStates[0];
        this.cash = state.cash;
        this.realizedPnl = state.realizedPnl;
        this.totalFees = state.totalFees;
        this.winningTrades = state.winningTrades;
        this.totalClosedTrades = state.totalClosedTrades;
        this.isPaused = state.isPaused;
        this.tradeCounter = state.tradeCounter;
        console.log(`[PAPER_BI] Loaded account state: cash=$${this.cash.toFixed(2)}, realizedPnl=$${this.realizedPnl.toFixed(2)}`);
      } else {
        await this.saveAccountState();
        console.log("[PAPER_BI] Created new account state in database");
      }

      const dbPositions = await db.select().from(paperBiPositions);
      for (const dbPos of dbPositions) {
        const position: PaperBiPosition = {
          id: dbPos.visibleId,
          symbol: dbPos.symbol,
          side: dbPos.side as BiSide,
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
          entryMode: dbPos.entryMode as BiEntryMode,
          exitPlan: dbPos.exitPlan as BiExitPlanState,
        };
        this.positions.set(dbPos.symbol, position);
      }
      console.log(`[PAPER_BI] Loaded ${this.positions.size} positions from database`);

      const dbTrades = await db.select().from(paperBiTrades).orderBy(paperBiTrades.timestamp);
      for (const dbTrade of dbTrades) {
        const trade: PaperBiTrade = {
          id: dbTrade.visibleId,
          timestamp: dbTrade.timestamp,
          symbol: dbTrade.symbol,
          side: dbTrade.side as BiSide,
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
      console.log(`[PAPER_BI] Loaded ${this.trades.length} trades from database`);

      this.initialized = true;
    } catch (error) {
      console.error("[PAPER_BI] Failed to initialize from database:", error);
      this.initialized = true;
    }
  }

  private async saveAccountState(): Promise<void> {
    try {
      const existing = await db.select().from(paperBiAccountState).limit(1);
      const stateData = {
        cash: this.cash,
        realizedPnl: this.realizedPnl,
        totalFees: this.totalFees,
        winningTrades: this.winningTrades,
        totalClosedTrades: this.totalClosedTrades,
        isPaused: this.isPaused,
        tradeCounter: this.tradeCounter,
      };

      if (existing.length > 0) {
        await db.update(paperBiAccountState)
          .set(stateData)
          .where(eq(paperBiAccountState.id, existing[0].id));
      } else {
        await db.insert(paperBiAccountState).values(stateData);
      }
    } catch (error) {
      console.error("[PAPER_BI] Failed to save account state:", error);
    }
  }

  private scheduleSave(): void {
    if (this.saveDebounce) clearTimeout(this.saveDebounce);
    this.saveDebounce = setTimeout(() => this.saveAccountState(), 3000);
  }

  private async saveTrade(trade: PaperBiTrade): Promise<void> {
    try {
      const insertData: InsertPaperBiTrade = {
        visibleId: trade.id,
        timestamp: trade.timestamp,
        symbol: trade.symbol,
        side: trade.side,
        action: trade.action,
        price: trade.price,
        qty: trade.qty,
        notional: trade.notional,
        fee: trade.fee,
        pnl: trade.pnl,
        reason: trade.reason,
      };
      await db.insert(paperBiTrades).values(insertData);
    } catch (error) {
      console.error("[PAPER_BI] Failed to save trade:", error);
    }
  }

  private async savePosition(position: PaperBiPosition): Promise<void> {
    try {
      const insertData: InsertPaperBiPosition = {
        visibleId: position.id,
        symbol: position.symbol,
        side: position.side,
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
      
      const existing = await db.select().from(paperBiPositions).where(eq(paperBiPositions.symbol, position.symbol)).limit(1);
      if (existing.length > 0) {
        await db.update(paperBiPositions).set(insertData).where(eq(paperBiPositions.id, existing[0].id));
      } else {
        await db.insert(paperBiPositions).values(insertData);
      }
    } catch (error) {
      console.error("[PAPER_BI] Failed to save position:", error);
    }
  }

  private async deletePosition(symbol: string): Promise<void> {
    try {
      await db.delete(paperBiPositions).where(eq(paperBiPositions.symbol, symbol));
    } catch (error) {
      console.error("[PAPER_BI] Failed to delete position:", error);
    }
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
    const ema20Trending = ema20_now > ema20_prev;
    const ema20Falling = ema20_now < ema20_prev;

    const reasons: string[] = [];

    if (rsi >= 78 || priceDistance20 >= 0.10 || burstPct3 >= 0.18) {
      reasons.push(`RSI=${rsi.toFixed(1)}, Dist=${(priceDistance20*100).toFixed(1)}%, Burst=${(burstPct3*100).toFixed(1)}%`);
      return { regime: "PARABOLIC_UP", reasons };
    }

    if (rsi <= 22 || priceDistance20 <= -0.10 || burstPct3 <= -0.18) {
      reasons.push(`RSI=${rsi.toFixed(1)}, Dist=${(priceDistance20*100).toFixed(1)}%, Burst=${(burstPct3*100).toFixed(1)}%`);
      return { regime: "PARABOLIC_DOWN", reasons };
    }

    if (close >= ema20 && ema20Trending && rsi >= 45 && rsi <= 72) {
      reasons.push(`Close>=EMA20, EMA20 rising, RSI=${rsi.toFixed(1)}`);
      return { regime: "TREND_UP", reasons };
    }

    if (close <= ema20 && ema20Falling && rsi >= 28 && rsi <= 60) {
      reasons.push(`Close<=EMA20, EMA20 falling, RSI=${rsi.toFixed(1)}`);
      return { regime: "TREND_DOWN", reasons };
    }

    reasons.push(`No clear trend: RSI=${rsi.toFixed(1)}, Dist=${(priceDistance20*100).toFixed(1)}%`);
    return { regime: "RANGE", reasons };
  }

  private calculateIndicators(klines: Kline[]): {
    ema10: number;
    ema20: number;
    rsi: number;
    priceDistance20: number;
    volRatio: number;
    peakHigh: number;
    demandLow: number;
    close: number;
    high: number;
    low: number;
    open: number;
    upperWick: number;
    body: number;
    wickBodyRatio: number;
    ema20Slope: number;
    prevRsi: number;
    prevClose: number;
    prevHigh: number;
    candleTime: number;
  } | null {
    if (klines.length < 30) return null;
    
    const closes = klines.map(k => k.close);
    const highs = klines.map(k => k.high);
    const lows = klines.map(k => k.low);
    const opens = klines.map(k => k.open);
    const volumes = klines.map(k => k.volume);
    
    const lastK = klines[klines.length - 1];
    const close = lastK.close;
    const high = lastK.high;
    const low = lastK.low;
    const open = lastK.open;
    const candleTime = lastK.openTime;
    
    // Candle structure analysis
    const upperWick = high - Math.max(open, close);
    const body = Math.abs(close - open);
    const wickBodyRatio = body > 0.00001 ? upperWick / body : 0;
    
    const ema10 = calculateEMA(closes, 10);
    const ema20 = calculateEMA(closes, 20);
    const rsi = calculateRSI(closes);
    const priceDistance20 = (close - ema20) / ema20;
    
    // EMA20 slope: compare to average of prev 3
    const ema20_prev1 = calculateEMA(closes.slice(0, -1), 20);
    const ema20_prev2 = calculateEMA(closes.slice(0, -2), 20);
    const ema20_prev3 = calculateEMA(closes.slice(0, -3), 20);
    const ema20AvgPrev = (ema20_prev1 + ema20_prev2 + ema20_prev3) / 3;
    const ema20Slope = ema20 - ema20AvgPrev;
    
    // Previous candle data
    const prevClose = closes[closes.length - 2] || close;
    const prevHigh = highs[highs.length - 2] || high;
    const prevRsi = calculateRSI(closes.slice(0, -1));
    
    const volNow = volumes[volumes.length - 1];
    const volAvg20 = volumes.slice(-20).reduce((a, b) => a + b, 0) / 20;
    const volRatio = volNow / volAvg20;

    const lookback = Math.min(96, klines.length);
    const peakHigh = Math.max(...highs.slice(-lookback));
    const demandLow = Math.min(...lows.slice(-lookback));

    return { 
      ema10, ema20, rsi, priceDistance20, volRatio, peakHigh, demandLow, 
      close, high, low, open, upperWick, body, wickBodyRatio, 
      ema20Slope, prevRsi, prevClose, prevHigh, candleTime 
    };
  }

  private canTrigger(symbol: string, klines: Kline[]): boolean {
    const now = Date.now();
    const currentCandle = klines[klines.length - 1]?.openTime || 0;
    const state = this.signalTriggers.get(symbol);
    
    if (!state) {
      this.signalTriggers.set(symbol, { lastTriggeredAt: 0, lastCandleTime: 0 });
      return true;
    }

    if (now - state.lastTriggeredAt < PaperBiEngine.COOLDOWN_MS) return false;
    if (state.lastCandleTime === currentCandle) return false;
    
    return true;
  }

  private markTriggered(symbol: string, candleTime: number): void {
    this.signalTriggers.set(symbol, { lastTriggeredAt: Date.now(), lastCandleTime: candleTime });
  }

  async processSignals(
    symbol: string,
    klines: Kline[],
    markPrice: number
  ): Promise<void> {
    if (this.isPaused) return;
    if (!this.initialized) await this.initialize();

    this.klineCache.set(symbol, klines);
    const regime = this.classifyRegime(klines);
    this.regimeCache.set(symbol, regime);

    // Check SHORT watches first (can trigger even when max positions reached if watch was set)
    await this.processShortS1Watch(symbol, klines, markPrice, regime);
    await this.processShortS2Watch(symbol, klines, markPrice, regime);

    if (this.positions.has(symbol)) return;
    if (this.positions.size >= this.settings.maxPositions) return;
    if (this.cash < this.settings.marginPerTrade) {
      return;
    }
    if (!this.canTrigger(symbol, klines)) return;

    const ind = this.calculateIndicators(klines);
    if (!ind) return;

    const { ema10, ema20, rsi, priceDistance20, volRatio, peakHigh, close, high, wickBodyRatio, open, candleTime } = ind;

    // ============ LONG LOGIC (UNCHANGED) ============
    if (regime.regime !== "PARABOLIC_UP" && regime.regime !== "PARABOLIC_DOWN") {
      if (rsi <= 72 && priceDistance20 <= 0.08 && high < peakHigh * (1 - 0.006)) {
        if (close > ema10 && ema10 > ema20 && volRatio > 1.2) {
          if (regime.regime !== "TREND_DOWN") {
            const reason = `LONG PRE_PUMP: Close>${ema10.toFixed(2)}>EMA20, RSI=${rsi.toFixed(1)}, Vol=${volRatio.toFixed(2)}x`;
            await this.openPosition(symbol, "LONG", "PRE_PUMP_CONFIRM", markPrice, reason, ind);
            this.markTriggered(symbol, candleTime);
            return;
          }
        }
      }
    }

    // ============ NEW SHORT LOGIC ============
    // Block ALL short entries in PARABOLIC_DOWN (chase prevention)
    if (regime.regime === "PARABOLIC_DOWN") {
      return;
    }

    // Setup S1: Double-Tap Peak Rejection
    // Check if we should start a S1 watch
    const peakZone = peakHigh * (1 - SHORT_CONFIG.peakZoneBuffer);
    const isRejectCandle = wickBodyRatio >= SHORT_CONFIG.rejectWickBody && close <= open;
    const touchedPeakZone = high >= peakZone;
    const notChasingDown = priceDistance20 >= SHORT_CONFIG.maxDownDist20S1;

    if (touchedPeakZone && isRejectCandle && notChasingDown && !this.shortS1Watches.has(symbol)) {
      // Start S1 watch - wait for next candle confirmation
      const barDuration = 30 * 60 * 1000; // 30m
      const s1Watch: ShortS1Watch = {
        symbol,
        startCandleTime: candleTime,
        peakHigh,
        rejectCandleRsi: rsi,
        ema10AtReject: ema10,
        ema20AtReject: ema20,
        expireCandleTime: candleTime + barDuration * 3, // expires in 3 bars
      };
      this.shortS1Watches.set(symbol, s1Watch);
      console.log(`[PAPER_BI] S1 WATCH START ${symbol}: peakHigh=${peakHigh.toFixed(4)}, wickBody=${wickBodyRatio.toFixed(2)}, RSI=${rsi.toFixed(1)}`);
    }

    // Setup S2: Breakdown -> Retest Fail
    // Only in non-TREND_UP regime
    if (regime.regime !== "TREND_UP") {
      const isBreakdown = close < ema20 && volRatio >= SHORT_CONFIG.breakdownVolRatio;
      const notChasingDownS2 = rsi >= SHORT_CONFIG.minRsiS2 && priceDistance20 >= SHORT_CONFIG.maxDownDist20S2;
      
      if (isBreakdown && notChasingDownS2 && !this.shortS2Watches.has(symbol)) {
        const barDuration = 30 * 60 * 1000;
        const s2Watch: ShortS2Watch = {
          symbol,
          breakdownCandleTime: candleTime,
          ema20AtBreakdown: ema20,
          expireCandleTime: candleTime + barDuration * 6, // expires in 6 bars
          retestSeen: false,
        };
        this.shortS2Watches.set(symbol, s2Watch);
        console.log(`[PAPER_BI] S2 WATCH START ${symbol}: Breakdown close<EMA20, Vol=${volRatio.toFixed(2)}x, EMA20=${ema20.toFixed(4)}`);
      }
    }
  }

  // Process SHORT S1 watch - next candle confirmation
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

    const { close, high, rsi, ema10, ema20, priceDistance20, candleTime, prevRsi, prevHigh } = ind;

    // Check expiry
    if (candleTime >= watch.expireCandleTime) {
      this.shortS1Watches.delete(symbol);
      console.log(`[PAPER_BI] S1 WATCH EXPIRED ${symbol}`);
      return;
    }

    // Only check on NEW candle after the reject candle
    if (candleTime <= watch.startCandleTime) return;

    // Block in PARABOLIC_DOWN
    if (regime.regime === "PARABOLIC_DOWN") {
      this.shortS1Watches.delete(symbol);
      return;
    }
    // In TREND_UP, S1 is still allowed but S2 is not

    // Already have position or max reached
    if (this.positions.has(symbol) || this.positions.size >= this.settings.maxPositions) {
      this.shortS1Watches.delete(symbol);
      return;
    }

    // Confirmation conditions:
    // C) nextClose < EMA10 (stricter: < EMA20)
    const closeConfirm = close < ema10;
    
    // D) RSI dropped from high and crossed below 60, OR RSI divergence (lower high in price + lower RSI)
    const rsiDropped = watch.rejectCandleRsi > SHORT_CONFIG.rsiRejectLevel && rsi < SHORT_CONFIG.rsiRejectLevel;
    const rsiDivergence = prevHigh > high && prevRsi > rsi; // lower high in price, lower RSI
    const momentumConfirm = rsiDropped || rsiDivergence;
    
    // E) Not chasing - recheck
    const notChasing = priceDistance20 >= SHORT_CONFIG.maxDownDist20S1;

    if (closeConfirm && momentumConfirm && notChasing) {
      const reason = `SHORT S1 (Double-Tap Peak Rejection): peakHigh=${watch.peakHigh.toFixed(4)}, ` +
        `wickBody=${((ind.upperWick || 0) / Math.max(ind.body || 0.0001, 0.0001)).toFixed(2)}, ` +
        `RSI=${watch.rejectCandleRsi.toFixed(1)}->${rsi.toFixed(1)}, ` +
        `Close<EMA10=${ema10.toFixed(4)}, Vol=${ind.volRatio.toFixed(2)}x`;

      // Structure stop for S1: peakHigh * (1 + stopBuffer)
      const structureStop = watch.peakHigh * (1 + SHORT_CONFIG.stopBuffer);

      await this.openShortPosition(symbol, "PEAK_FAIL", markPrice, reason, ind, structureStop);
      this.shortS1Watches.delete(symbol);
      this.markTriggered(symbol, candleTime);
    }
  }

  // Process SHORT S2 watch - retest fail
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

    const { close, high, rsi, ema10, ema20, priceDistance20, candleTime, ema20Slope } = ind;

    // Check expiry
    if (candleTime >= watch.expireCandleTime) {
      this.shortS2Watches.delete(symbol);
      console.log(`[PAPER_BI] S2 WATCH EXPIRED ${symbol}`);
      return;
    }

    // Block in PARABOLIC_DOWN or TREND_UP
    if (regime.regime === "PARABOLIC_DOWN" || regime.regime === "TREND_UP") {
      this.shortS2Watches.delete(symbol);
      return;
    }

    // Already have position or max reached
    if (this.positions.has(symbol) || this.positions.size >= this.settings.maxPositions) {
      this.shortS2Watches.delete(symbol);
      return;
    }

    // Only check on NEW candle after breakdown
    if (candleTime <= watch.breakdownCandleTime) return;

    // Step B: Check for retest (high touches EMA20 zone)
    const ema20Zone = watch.ema20AtBreakdown * (1 - SHORT_CONFIG.shortRetestBand);
    if (!watch.retestSeen && high >= ema20Zone) {
      watch.retestSeen = true;
      console.log(`[PAPER_BI] S2 RETEST SEEN ${symbol}: high=${high.toFixed(4)} >= EMA20zone=${ema20Zone.toFixed(4)}`);
    }

    // Step C+D: If retest seen, check for fail
    if (watch.retestSeen) {
      const retestFailed = close < ema20 && close < ema10;
      const ema20SlopeNeg = ema20Slope < 0;
      const notChasing = rsi >= SHORT_CONFIG.minRsiS2 && priceDistance20 >= SHORT_CONFIG.maxDownDist20S2;

      if (retestFailed && ema20SlopeNeg && notChasing) {
        const reason = `SHORT S2 (Breakdown Retest Fail): EMA20breakdown=${watch.ema20AtBreakdown.toFixed(4)}, ` +
          `retest high=${high.toFixed(4)}, Close=${close.toFixed(4)}<EMA10=${ema10.toFixed(4)}<EMA20=${ema20.toFixed(4)}, ` +
          `RSI=${rsi.toFixed(1)}, Slope=${ema20Slope.toFixed(6)}`;

        // Structure stop for S2: EMA20 at breakdown * (1 + stopBuffer)
        const structureStop = watch.ema20AtBreakdown * (1 + SHORT_CONFIG.stopBuffer);

        await this.openShortPosition(symbol, "EMA20_BREAKDOWN_RETEST", markPrice, reason, ind, structureStop);
        this.shortS2Watches.delete(symbol);
        this.markTriggered(symbol, candleTime);
      }
    }
  }

  // Open SHORT position with structure stop
  private async openShortPosition(
    symbol: string,
    mode: BiEntryMode,
    markPrice: number,
    reason: string,
    ind: NonNullable<ReturnType<typeof this.calculateIndicators>>,
    structureStop: number
  ): Promise<void> {
    const margin = this.settings.marginPerTrade;
    const notional = margin * this.settings.leverage;

    const { price: entryPrice, slippagePct } = await getExecutionPrice(symbol, "SELL", notional, markPrice);

    const qty = notional / entryPrice;
    const fee = notional * PaperBiEngine.FEE_RATE;

    this.cash -= margin + fee;
    this.totalFees += fee;
    this.tradeCounter++;

    const position: PaperBiPosition = {
      id: `bi-pos-${this.tradeCounter}`,
      symbol,
      side: "SHORT",
      entryPrice,
      markPrice: entryPrice,
      qty,
      qtyRemaining: qty,
      notional,
      leverage: this.settings.leverage,
      marginUsed: margin,
      unrealizedPnl: 0,
      unrealizedPnlPercent: 0,
      stopLossPrice: structureStop,
      openedAt: Date.now(),
      signalReason: `${reason} | Slippage: ${slippagePct.toFixed(3)}%`,
      entryMode: mode,
      exitPlan: {
        tp1Done: false,
        tp2Done: false,
        stallDone: false,
        runnerMode: false,
        peakHigh: ind.peakHigh,
        demandLow: ind.demandLow,
        stallCount: 0,
        lastActionCandleTime: 0,
        ema10: ind.ema10,
        ema20: ind.ema20,
        openCandleTime: ind.candleTime,
        structureStop,
        originalQty: qty,
      },
    };

    this.positions.set(symbol, position);
    await this.savePosition(position);

    const trade: PaperBiTrade = {
      id: `bi-trade-${this.tradeCounter}`,
      timestamp: Date.now(),
      symbol,
      side: "SHORT",
      action: "OPEN_SHORT",
      price: entryPrice,
      qty,
      notional,
      fee,
      pnl: null,
      reason: `${reason} | Slippage: ${slippagePct.toFixed(3)}%`,
    };

    this.trades.push(trade);
    await this.saveTrade(trade);
    this.scheduleSave();

    console.log(`[PAPER_BI] OPEN SHORT ${symbol} @ $${entryPrice.toFixed(4)}, slip=${slippagePct.toFixed(3)}%, stop=$${structureStop.toFixed(4)}, margin=$${margin}`);
  }

  private async openPosition(
    symbol: string,
    side: BiSide,
    mode: BiEntryMode,
    markPrice: number,
    reason: string,
    ind: ReturnType<typeof this.calculateIndicators>
  ): Promise<void> {
    if (!ind) return;

    const margin = this.settings.marginPerTrade;
    const notional = margin * this.settings.leverage;

    const orderSide = side === "LONG" ? "BUY" : "SELL";
    const { price: entryPrice, slippagePct } = await getExecutionPrice(symbol, orderSide, notional, markPrice);

    const qty = notional / entryPrice;
    const fee = notional * PaperBiEngine.FEE_RATE;

    this.cash -= margin + fee;
    this.totalFees += fee;
    this.tradeCounter++;

    const slPrice = side === "LONG"
      ? entryPrice * (1 - this.settings.stopLossPct)
      : entryPrice * (1 + this.settings.stopLossPct);

    const position: PaperBiPosition = {
      id: `bi-pos-${this.tradeCounter}`,
      symbol,
      side,
      entryPrice,
      markPrice: entryPrice,
      qty,
      qtyRemaining: qty,
      notional,
      leverage: this.settings.leverage,
      marginUsed: margin,
      unrealizedPnl: 0,
      unrealizedPnlPercent: 0,
      stopLossPrice: slPrice,
      openedAt: Date.now(),
      signalReason: `${reason} | Slippage: ${slippagePct.toFixed(3)}%`,
      entryMode: mode,
      exitPlan: {
        tp1Done: false,
        tp2Done: false,
        stallDone: false,
        runnerMode: false,
        peakHigh: ind.peakHigh,
        demandLow: ind.demandLow,
        stallCount: 0,
        lastActionCandleTime: 0,
        ema10: ind.ema10,
        ema20: ind.ema20,
      },
    };

    this.positions.set(symbol, position);
    await this.savePosition(position);

    const trade: PaperBiTrade = {
      id: `bi-trade-${this.tradeCounter}`,
      timestamp: Date.now(),
      symbol,
      side,
      action: `OPEN_${side}`,
      price: entryPrice,
      qty,
      notional,
      fee,
      pnl: null,
      reason: `${reason} | Slippage: ${slippagePct.toFixed(3)}%`,
    };

    this.trades.push(trade);
    await this.saveTrade(trade);
    this.scheduleSave();

    console.log(`[PAPER_BI] OPEN ${side} ${symbol} @ $${entryPrice.toFixed(4)}, slip=${slippagePct.toFixed(3)}%, qty=${qty.toFixed(6)}, margin=$${margin}`);
  }

  async updateMarkPrices(prices: Map<string, number>): Promise<void> {
    if (!this.initialized) await this.initialize();

    for (const [symbol, position] of Array.from(this.positions.entries())) {
      const price = prices.get(symbol);
      if (!price) continue;

      position.markPrice = price;
      const priceDiff = position.side === "LONG"
        ? (price - position.entryPrice)
        : (position.entryPrice - price);
      position.unrealizedPnl = priceDiff * position.qtyRemaining;
      position.unrealizedPnlPercent = (priceDiff / position.entryPrice) * 100 * position.leverage;
    }
  }

  async checkExits(prices: Map<string, number>): Promise<void> {
    if (this.isPaused) return;
    if (!this.initialized) await this.initialize();

    for (const [symbol, position] of Array.from(this.positions.entries())) {
      const price = prices.get(symbol);
      if (!price) continue;

      const klines = this.klineCache.get(symbol);
      if (!klines || klines.length < 30) continue;

      const ind = this.calculateIndicators(klines);
      if (!ind) continue;

      const { ema10, ema20, close, peakHigh, demandLow } = ind;
      position.exitPlan.ema10 = ema10;
      position.exitPlan.ema20 = ema20;

      const currentCandle = klines[klines.length - 1].openTime;
      if (position.exitPlan.lastActionCandleTime === currentCandle) continue;

      if (position.side === "LONG") {
        if (price <= position.stopLossPrice) {
          await this.closePosition(symbol, position.qtyRemaining, price, "CLOSE_SL", `Stop loss hit @ $${price.toFixed(4)}`);
          continue;
        }

        const peakZone = peakHigh * (1 - 0.006);
        if (!position.exitPlan.tp1Done && close >= peakZone) {
          const sellQty = position.qtyRemaining * 0.5;
          await this.closePosition(symbol, sellQty, price, "CLOSE_TP1", `TP1 50% @ peak zone $${peakZone.toFixed(4)}`);
          position.exitPlan.tp1Done = true;
          position.exitPlan.lastActionCandleTime = currentCandle;
          continue;
        }

        if (position.exitPlan.tp1Done && !position.exitPlan.tp2Done && close >= peakZone) {
          const sellQty = position.qtyRemaining * 0.6;
          await this.closePosition(symbol, sellQty, price, "CLOSE_TP2", `TP2 30% @ second peak touch`);
          position.exitPlan.tp2Done = true;
          position.exitPlan.runnerMode = true;
          position.exitPlan.lastActionCandleTime = currentCandle;
          continue;
        }

        if (position.exitPlan.runnerMode) {
          if (close < ema20) {
            await this.closePosition(symbol, position.qtyRemaining, price, "CLOSE_RUNNER", `Runner exit: Close<EMA20`);
            continue;
          }
          if (close < ema10) {
            position.exitPlan.stallCount++;
            if (position.exitPlan.stallCount >= 2) {
              await this.closePosition(symbol, position.qtyRemaining, price, "CLOSE_RUNNER", `Runner exit: Close<EMA10 confirmed`);
              continue;
            }
          } else {
            position.exitPlan.stallCount = 0;
          }
        }

        if (!position.exitPlan.stallDone && position.unrealizedPnl > 0) {
          if (close < ema20) {
            position.exitPlan.stallCount++;
            if (position.exitPlan.stallCount >= 4) {
              const sellQty = position.qtyRemaining * 0.5;
              await this.closePosition(symbol, sellQty, price, "CLOSE_STALL", `Stall exit 50%: 4 bars below EMA20 with profit`);
              position.exitPlan.stallDone = true;
              position.exitPlan.lastActionCandleTime = currentCandle;
            }
          } else {
            position.exitPlan.stallCount = 0;
          }
        }

      } else {
        // ============ NEW SHORT EXIT LOGIC ============
        
        // Structure Stop (replaces fixed 3% stop)
        const structureStop = position.exitPlan.structureStop || position.stopLossPrice;
        if (price >= structureStop) {
          await this.closePosition(symbol, position.qtyRemaining, price, "CLOSE_STOP", 
            `Structure stop hit @ $${price.toFixed(4)} >= stop $${structureStop.toFixed(4)}`);
          continue;
        }

        // Calculate bars held for time stop
        const barDuration = 30 * 60 * 1000; // 30m
        // Ensure we use candle time, not real time - round openedAt to candle boundary if openCandleTime not set
        const openCandleTime = position.exitPlan.openCandleTime || 
          Math.floor(position.openedAt / barDuration) * barDuration;
        const barsHeld = Math.floor((currentCandle - openCandleTime) / barDuration);
        position.exitPlan.barsHeld = barsHeld;

        // Time Stop: 12 bars without TP1 -> full close
        if (!position.exitPlan.tp1Done && barsHeld >= SHORT_CONFIG.timeStopBars) {
          await this.closePosition(symbol, position.qtyRemaining, price, "CLOSE_TIME", 
            `Time stop: ${barsHeld} bars held without TP1, price=$${price.toFixed(4)}`);
          continue;
        }

        // Calculate targets
        const demandZone = demandLow * (1 + SHORT_CONFIG.demandZoneBuffer);
        const ema20Touch = close <= ema20;
        const demandTouch = close <= demandZone;
        
        // Use originalQty for correct proportional sizing (50/30/20 split)
        const originalQty = position.exitPlan.originalQty || position.qty;
        
        // TP1: 50% of original when price touches EMA20 OR demand zone (whichever first)
        if (!position.exitPlan.tp1Done && (ema20Touch || demandTouch)) {
          const buyQty = Math.min(originalQty * SHORT_CONFIG.tp1Pct, position.qtyRemaining);
          const target = demandTouch ? `demand zone $${demandZone.toFixed(4)}` : `EMA20 $${ema20.toFixed(4)}`;
          await this.closePosition(symbol, buyQty, price, "CLOSE_TP1", 
            `TP1 ${(SHORT_CONFIG.tp1Pct*100).toFixed(0)}% @ ${target}, close=$${close.toFixed(4)}`);
          position.exitPlan.tp1Done = true;
          position.exitPlan.lastActionCandleTime = currentCandle;
          continue;
        }

        // TP2: 30% of original when price touches demand zone (after TP1)
        if (position.exitPlan.tp1Done && !position.exitPlan.tp2Done && demandTouch) {
          const buyQty = Math.min(originalQty * SHORT_CONFIG.tp2Pct, position.qtyRemaining);
          await this.closePosition(symbol, buyQty, price, "CLOSE_TP2", 
            `TP2 ${(SHORT_CONFIG.tp2Pct*100).toFixed(0)}% @ demand zone $${demandZone.toFixed(4)}`);
          position.exitPlan.tp2Done = true;
          position.exitPlan.runnerMode = true;
          position.exitPlan.lastActionCandleTime = currentCandle;
          continue;
        }

        // Runner: remaining 20%
        if (position.exitPlan.runnerMode) {
          // Exit immediately if close > EMA20 (strong reversal)
          if (close > ema20) {
            await this.closePosition(symbol, position.qtyRemaining, price, "CLOSE_RUNNER", 
              `Runner exit: Close $${close.toFixed(4)} > EMA20 $${ema20.toFixed(4)} (strong reversal)`);
            continue;
          }
          
          // Exit if close > EMA10 for 2 consecutive candles
          if (close > ema10) {
            position.exitPlan.stallCount++;
            if (position.exitPlan.stallCount >= 2) {
              await this.closePosition(symbol, position.qtyRemaining, price, "CLOSE_RUNNER", 
                `Runner exit: Close $${close.toFixed(4)} > EMA10 $${ema10.toFixed(4)} confirmed (2 bars)`);
              continue;
            }
          } else {
            position.exitPlan.stallCount = 0;
          }
        }
      }

      await this.savePosition(position);
    }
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

    const closingQty = Math.min(qty, position.qtyRemaining);
    const estimatedNotional = closingQty * markPrice;

    const exitOrderSide = position.side === "LONG" ? "SELL" : "BUY";
    const { price: exitPrice, slippagePct } = await getExecutionPrice(symbol, exitOrderSide, estimatedNotional, markPrice);

    const notional = closingQty * exitPrice;
    const fee = notional * PaperBiEngine.FEE_RATE;
    
    const priceDiff = position.side === "LONG"
      ? (exitPrice - position.entryPrice)
      : (position.entryPrice - exitPrice);
    const pnl = priceDiff * closingQty - fee;

    const marginToReturn = position.marginUsed * (closingQty / position.qty);
    this.cash += marginToReturn + pnl;
    this.realizedPnl += pnl;
    this.totalFees += fee;
    this.tradeCounter++;

    position.qtyRemaining -= closingQty;

    const trade: PaperBiTrade = {
      id: `bi-trade-${this.tradeCounter}`,
      timestamp: Date.now(),
      symbol,
      side: position.side,
      action,
      price: exitPrice,
      qty: closingQty,
      notional,
      fee,
      pnl,
      reason: `${reason} | Slippage: ${slippagePct.toFixed(3)}%`,
    };

    this.trades.push(trade);
    await this.saveTrade(trade);

    if (position.qtyRemaining <= 0.00001) {
      this.totalClosedTrades++;
      if (pnl > 0) this.winningTrades++;
      this.positions.delete(symbol);
      await this.deletePosition(symbol);
      console.log(`[PAPER_BI] CLOSE ${position.side} ${symbol} fully @ $${exitPrice.toFixed(4)}, slip=${slippagePct.toFixed(3)}%, pnl=$${pnl.toFixed(2)}`);
    } else {
      await this.savePosition(position);
      console.log(`[PAPER_BI] PARTIAL CLOSE ${position.side} ${symbol} ${closingQty.toFixed(6)} @ $${exitPrice.toFixed(4)}, slip=${slippagePct.toFixed(3)}%, pnl=$${pnl.toFixed(2)}`);
    }

    this.scheduleSave();
  }

  async reset(): Promise<void> {
    this.cash = this.settings.initialCapital;
    this.realizedPnl = 0;
    this.totalFees = 0;
    this.positions.clear();
    this.trades = [];
    this.winningTrades = 0;
    this.totalClosedTrades = 0;
    this.isPaused = false;
    this.signalTriggers.clear();
    this.watches.clear();
    this.shortS1Watches.clear();
    this.shortS2Watches.clear();
    this.tradeCounter = 0;

    try {
      await db.delete(paperBiPositions);
      await db.delete(paperBiTrades);
      const existing = await db.select().from(paperBiAccountState).limit(1);
      if (existing.length > 0) {
        await db.delete(paperBiAccountState).where(eq(paperBiAccountState.id, existing[0].id));
      }
      await this.saveAccountState();
      console.log("[PAPER_BI] Account reset complete");
    } catch (error) {
      console.error("[PAPER_BI] Failed to reset:", error);
    }
  }

  async updateSettings(newSettings: Partial<PaperBiSettings>): Promise<PaperBiSettings> {
    const oldCapital = this.settings.initialCapital;
    
    if (newSettings.initialCapital !== undefined) this.settings.initialCapital = newSettings.initialCapital;
    if (newSettings.marginPerTrade !== undefined) this.settings.marginPerTrade = newSettings.marginPerTrade;
    if (newSettings.leverage !== undefined) this.settings.leverage = newSettings.leverage;
    if (newSettings.maxPositions !== undefined) this.settings.maxPositions = newSettings.maxPositions;
    if (newSettings.stopLossPct !== undefined) this.settings.stopLossPct = newSettings.stopLossPct;

    // If capital changed, reset the account
    if (newSettings.initialCapital !== undefined && newSettings.initialCapital !== oldCapital) {
      await this.reset();
    }

    console.log(`[PAPER_BI] Settings updated:`, this.settings);
    return this.settings;
  }

  togglePause(): boolean {
    this.isPaused = !this.isPaused;
    this.scheduleSave();
    return this.isPaused;
  }

  async closeAll(prices: Map<string, number>): Promise<void> {
    for (const [symbol, position] of Array.from(this.positions.entries())) {
      const price = prices.get(symbol) || position.markPrice;
      await this.closePosition(symbol, position.qtyRemaining, price, "CLOSE_MANUAL", "Manual close all");
    }
  }

  getState(): PaperBiState {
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
      trades: this.trades.slice(-100),
      isPaused: this.isPaused,
      winRate: this.totalClosedTrades > 0 ? this.winningTrades / this.totalClosedTrades : 0,
      totalTrades: this.totalClosedTrades,
      winningTrades: this.winningTrades,
      regimes: regimesObj,
      params: {
        initialCapital: this.settings.initialCapital,
        marginPerTrade: this.settings.marginPerTrade,
        leverage: this.settings.leverage,
        maxPositions: this.settings.maxPositions,
        stopLossPct: this.settings.stopLossPct,
      },
    };
  }
}

export const paperBiEngine = new PaperBiEngine();
