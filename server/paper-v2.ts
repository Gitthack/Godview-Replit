import { config } from "./config";
import { db } from "./db";
import { eq } from "drizzle-orm";
import { 
  paperV2Trades, 
  paperV2Positions, 
  paperV2AccountState,
  type InsertPaperV2Trade,
  type InsertPaperV2Position,
  type InsertPaperV2AccountState,
} from "@shared/schema";
import { notifyOpenPosition, notifyClosePosition } from "./notify";
import type { 
  Position, 
  Trade, 
  PaperAccountState, 
  PaperSettings, 
  SignalColor,
  ExitPlanState,
  Kline,
  WatchState,
  Regime,
  EntryMode,
  RegimeInfo
} from "@shared/schema";
import { 
  classifyRegime, 
  checkEntryFilter, 
  checkContinuationRetest 
} from "./strategy";
import { canOpen, tryClose, recordOpenResult, recordCloseResult, recordDuplicateClose, isBlacklisted, computeTpMovePct, MIN_TP1_MOVE_PCT, type CloseResult } from "./guards/exitGuard";
import { logTradeEvent } from "./guards/tradeLogger";
import { getExecutionPrice } from "./binance";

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

class PaperV2TradingEngine {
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
  private initialized: boolean = false;
  private saveDebounce: NodeJS.Timeout | null = null;
  private activeWatches: Map<string, WatchState> = new Map();
  private blockedLogThrottle: Map<string, number> = new Map();
  private approvedCloseKeys: Set<string> = new Set();

  private static readonly INITIAL_CAPITAL = 10000;
  private static readonly MAX_PER_POSITION = 1000;
  private static readonly FIXED_LEVERAGE = 5;
  private static readonly MAX_POSITIONS = 5;

  private static readonly MIN_CLOSE_NOTIONAL = 5;

  constructor() {
    this.settings = {
      ...config.paper,
      exitPlan: {
        ...config.paper.exitPlan,
        peakZoneBuffer: 0.009,
        emaRetestBand: 0.006,
        tp1SellPct: 0.70,
        tp2SellPct: 0.20,
        stallBars: 8,
        stallExitPct: 0.30,
        runnerConfirmBars: 2,
        nextTouchWindowBars: 18,
      },
    };
    this.equity = PaperV2TradingEngine.INITIAL_CAPITAL;
    this.cash = PaperV2TradingEngine.INITIAL_CAPITAL;
  }

  async initialize(): Promise<void> {
    if (this.initialized) return;
    
    try {
      const accountStates = await db.select().from(paperV2AccountState).limit(1);
      
      if (accountStates.length > 0) {
        const state = accountStates[0];
        this.cash = state.cash;
        this.realizedPnl = state.realizedPnl;
        this.winningTrades = state.winningTrades;
        this.totalClosedTrades = state.totalClosedTrades;
        this.isPaused = state.isPaused;
        this.tradeCounter = state.tradeCounter;
        console.log(`[PAPER-V2] Loaded account state: cash=$${this.cash.toFixed(2)}, realizedPnl=$${this.realizedPnl.toFixed(2)}`);
      } else {
        await this.saveAccountState();
        console.log("[PAPER-V2] Created new account state in database");
      }

      const dbPositions = await db.select().from(paperV2Positions);
      for (const dbPos of dbPositions) {
        const position: Position = {
          id: dbPos.visibleId,
          symbol: dbPos.symbol,
          side: dbPos.side as "LONG",
          entryPrice: dbPos.entryPrice,
          markPrice: dbPos.markPrice,
          qty: dbPos.qty,
          qtyRemaining: dbPos.qtyRemaining,
          notional: dbPos.notional,
          leverage: dbPos.leverage,
          unrealizedPnl: dbPos.unrealizedPnl,
          unrealizedPnlPercent: dbPos.unrealizedPnlPercent,
          stopLossPrice: dbPos.stopLossPrice,
          takeProfitPrice: dbPos.takeProfitPrice,
          openedAt: dbPos.openedAt,
          signalReason: dbPos.signalReason,
          exitPlan: dbPos.exitPlan as ExitPlanState,
          entryMode: (dbPos.entryMode || "PRE_PUMP_CONFIRM") as EntryMode,
          currentRegime: (dbPos.currentRegime || "PRE_PUMP") as Regime,
          source: (dbPos.source || "AUTO") as "AUTO" | "MANUAL",
          slPct: dbPos.slPct ?? undefined,
          tpPct: dbPos.tpPct ?? undefined,
        };
        this.positions.set(position.symbol, position);
      }
      console.log(`[PAPER-V2] Loaded ${this.positions.size} positions from database`);

      const dbTrades = await db.select().from(paperV2Trades).orderBy(paperV2Trades.timestamp);
      for (const dbTrade of dbTrades) {
        const trade: Trade = {
          id: dbTrade.visibleId,
          timestamp: dbTrade.timestamp,
          symbol: dbTrade.symbol,
          action: dbTrade.action as Trade["action"],
          price: dbTrade.price,
          qty: dbTrade.qty,
          notional: dbTrade.notional,
          fee: dbTrade.fee,
          pnl: dbTrade.pnl,
          reason: dbTrade.reason,
          source: (dbTrade.source || "AUTO") as "AUTO" | "MANUAL",
        };
        this.trades.push(trade);
      }
      console.log(`[PAPER-V2] Loaded ${this.trades.length} trades from database`);

      this.initialized = true;
    } catch (error) {
      console.error("[PAPER-V2] Failed to initialize from database:", error);
      this.initialized = true;
    }
  }

  private scheduleSave(): void {
    if (this.saveDebounce) {
      clearTimeout(this.saveDebounce);
    }
    this.saveDebounce = setTimeout(() => {
      this.saveToDatabase().catch(err => console.error("[PAPER-V2] Save error:", err));
    }, 2000);
  }

  private async saveAccountState(): Promise<void> {
    const state: InsertPaperV2AccountState = {
      cash: this.cash,
      realizedPnl: this.realizedPnl,
      winningTrades: this.winningTrades,
      totalClosedTrades: this.totalClosedTrades,
      isPaused: this.isPaused,
      tradeCounter: this.tradeCounter,
      manualCash: this.cash,
      manualRealizedPnl: this.realizedPnl,
    };

    const existing = await db.select().from(paperV2AccountState).limit(1);
    if (existing.length > 0) {
      await db.update(paperV2AccountState).set(state).where(eq(paperV2AccountState.id, existing[0].id));
    } else {
      await db.insert(paperV2AccountState).values(state);
    }
  }

  private async saveToDatabase(): Promise<void> {
    try {
      await this.saveAccountState();
    } catch (error) {
      console.error("[PAPER-V2] Failed to save to database:", error);
    }
  }

  private async saveTrade(trade: Trade): Promise<void> {
    try {
      const dbTrade: InsertPaperV2Trade = {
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
        source: trade.source || "AUTO",
      };
      await db.insert(paperV2Trades).values(dbTrade);
    } catch (error) {
      console.error("[PAPER-V2] Failed to save trade:", error);
    }
  }

  private async savePosition(position: Position): Promise<void> {
    try {
      const dbPosition: InsertPaperV2Position = {
        visibleId: position.id,
        symbol: position.symbol,
        side: position.side,
        entryPrice: position.entryPrice,
        markPrice: position.markPrice,
        qty: position.qty,
        qtyRemaining: position.qtyRemaining,
        notional: position.notional,
        leverage: position.leverage,
        unrealizedPnl: position.unrealizedPnl,
        unrealizedPnlPercent: position.unrealizedPnlPercent,
        stopLossPrice: position.stopLossPrice,
        takeProfitPrice: position.takeProfitPrice,
        openedAt: position.openedAt,
        signalReason: position.signalReason,
        exitPlan: position.exitPlan,
        entryMode: position.entryMode,
        currentRegime: position.currentRegime,
        source: position.source || "AUTO",
        slPct: position.slPct ?? null,
        tpPct: position.tpPct ?? null,
      };

      const existing = await db.select().from(paperV2Positions).where(eq(paperV2Positions.symbol, position.symbol)).limit(1);
      if (existing.length > 0) {
        await db.update(paperV2Positions).set(dbPosition).where(eq(paperV2Positions.symbol, position.symbol));
      } else {
        await db.insert(paperV2Positions).values(dbPosition);
      }
    } catch (error) {
      console.error("[PAPER-V2] Failed to save position:", error);
    }
  }

  private async deletePosition(symbol: string): Promise<void> {
    try {
      await db.delete(paperV2Positions).where(eq(paperV2Positions.symbol, symbol));
    } catch (error) {
      console.error("[PAPER-V2] Failed to delete position:", error);
    }
  }

  getState(): PaperAccountState {
    let unrealizedPnl = 0;
    let manualUnrealizedPnl = 0;
    const positionsArray = Array.from(this.positions.values());
    let manualPositionsCount = 0;
    
    for (const pos of positionsArray) {
      unrealizedPnl += pos.unrealizedPnl;
      if (pos.source === "MANUAL") {
        manualUnrealizedPnl += pos.unrealizedPnl;
        manualPositionsCount++;
      }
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
      activeWatches: Array.from(this.activeWatches.values()),
      manualCapital: {
        initialCapital: PaperV2TradingEngine.INITIAL_CAPITAL,
        cash: this.cash,
        realizedPnl: this.realizedPnl,
        unrealizedPnl: unrealizedPnl,
        equity: this.cash + unrealizedPnl,
        maxPerPosition: PaperV2TradingEngine.MAX_PER_POSITION,
        leverage: PaperV2TradingEngine.FIXED_LEVERAGE,
        positionsCount: this.positions.size,
        maxPositions: PaperV2TradingEngine.MAX_POSITIONS,
      },
    };
  }

  getSettings(): PaperSettings {
    return { ...this.settings };
  }

  updateSettings(newSettings: Partial<PaperSettings>): void {
    this.settings = { ...this.settings, ...newSettings };
  }

  async reset(): Promise<void> {
    this.equity = PaperV2TradingEngine.INITIAL_CAPITAL;
    this.cash = PaperV2TradingEngine.INITIAL_CAPITAL;
    this.realizedPnl = 0;
    this.positions.clear();
    this.trades = [];
    this.winningTrades = 0;
    this.totalClosedTrades = 0;
    this.signalTriggers.clear();
    this.tradeCounter = 0;
    this.klineCache.clear();

    try {
      await db.delete(paperV2Trades);
      await db.delete(paperV2Positions);
      await this.saveAccountState();
      console.log("[PAPER-V2] Database cleared on reset");
    } catch (error) {
      console.error("[PAPER-V2] Failed to clear database on reset:", error);
    }
  }

  async togglePause(): Promise<boolean> {
    this.isPaused = !this.isPaused;
    this.scheduleSave();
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
      const rc = this.requestClose(existingPosition, symbol, "CLOSE_OVERHEAT", existingPosition.qtyRemaining, "Overheat signal");
      if (!rc.allowed) return;
      const overheatGuard = tryClose(existingPosition.id, symbol, "CLOSE_OVERHEAT", {
        symbol, positionId: existingPosition.id, action: "CLOSE_FULL", tpLevel: "OVERHEAT",
        entryPrice: existingPosition.entryPrice, exitPrice: currentPrice, qty: existingPosition.qtyRemaining,
        feeRate: this.settings.feeRate, side: "LONG",
      });
      if (!overheatGuard.allowed) {
        console.log(`[PAPER-V2] ${symbol}: OVERHEAT blocked by dedup [${existingPosition.id}] - ${overheatGuard.reason}`);
        return;
      }
      const overheatApproval = this.approveClose(existingPosition.id, "OVERHEAT");
      await this.closePositionFull(symbol, currentPrice, `Overheat signal - forced exit (RED) [${existingPosition.id}]`, undefined, overheatApproval);
      return;
    }

    if (existingPosition) {
      await this.processExitPlan(symbol, currentPrice, candleTime);
      return;
    }

    const guardCheck = canOpen(symbol, { symbol, entryPrice: currentPrice });
    if (!guardCheck.allowed) {
      console.log(`[PAPER-V2] ${symbol}: Guard blocked open - ${guardCheck.reason}`);
      return;
    }

    const cachedKlines = klines || this.klineCache.get(symbol);
    const rawKlines = cachedKlines?.map(k => ({
      openTime: k.openTime,
      open: k.open,
      high: k.high,
      low: k.low,
      close: k.close,
      volume: k.volume,
      closeTime: k.closeTime,
    })) || [];
    
    const regimeResult = classifyRegime(rawKlines);
    const regime = regimeResult.regime;
    
    await this.processWatches(symbol, regime, currentPrice, candleTime, rawKlines);
    
    if (regime === "PARABOLIC") {
      console.log(`[PAPER-V2] ${symbol}: PARABOLIC regime detected - skipping entry`);
      return;
    }
    
    const shouldTrigger =
      (this.settings.tradeOnSignal === "CONFIRM" && signalColor === "YELLOW") ||
      (this.settings.tradeOnSignal === "READY" && (signalColor === "GREEN" || signalColor === "YELLOW"));

    if (!shouldTrigger) return;
    if (!this.canTriggerSignal(symbol, candleTime)) return;
    if (this.positions.size >= PaperV2TradingEngine.MAX_POSITIONS) return;
    
    if (regime === "CONTINUATION") {
      await this.startContinuationWatch(symbol, candleTime, rawKlines);
      return;
    }
    
    const peakHigh = rawKlines.length > 0 ? findPeakHigh(cachedKlines!, this.settings.exitPlan.lookbackPeak) : 0;
    const rsi = regimeResult.metrics.rsi;
    const priceDistance20 = regimeResult.metrics.priceDistance20;
    
    const entryCheck = checkEntryFilter(rawKlines, peakHigh, rsi, priceDistance20);
    if (!entryCheck.allowed) {
      console.log(`[PAPER-V2] ${symbol}: Entry blocked - ${entryCheck.reasons.join(", ")}`);
      return;
    }

    await this.openPosition(symbol, currentPrice, avgAmplitude, signalColor, klines, "PRE_PUMP_CONFIRM", regime);
    this.recordSignalTrigger(symbol, candleTime);
  }
  
  private async startContinuationWatch(
    symbol: string,
    candleTime: number,
    klines: { openTime: number; open: number; high: number; low: number; close: number; volume: number; closeTime: number }[]
  ): Promise<void> {
    if (this.activeWatches.has(symbol)) return;
    
    const peakHigh = klines.length > 0 
      ? Math.max(...klines.slice(-this.settings.exitPlan.lookbackPeak).map(k => k.high))
      : 0;
    
    const watchExpireBars = config.continuation.watchExpireBars;
    const candleIntervalMs = 30 * 60 * 1000;
    
    const watch: WatchState = {
      active: true,
      symbol,
      startedCandleTime: candleTime,
      expireCandleTime: candleTime + watchExpireBars * candleIntervalMs,
      retestSeen: false,
      retestCandleTime: null,
      reclaimSeen: false,
      peakHigh,
      startKlineIndex: klines.length - 1,
    };
    
    this.activeWatches.set(symbol, watch);
    console.log(`[PAPER-V2] ${symbol}: Started CONTINUATION watch, expires in ${watchExpireBars} bars`);
  }
  
  private async processWatches(
    symbol: string,
    regime: Regime,
    currentPrice: number,
    candleTime: number,
    klines: { openTime: number; open: number; high: number; low: number; close: number; volume: number; closeTime: number }[]
  ): Promise<void> {
    const watch = this.activeWatches.get(symbol);
    if (!watch || !watch.active) return;
    
    if (candleTime >= watch.expireCandleTime) {
      console.log(`[PAPER-V2] ${symbol}: CONTINUATION watch expired`);
      this.activeWatches.delete(symbol);
      return;
    }
    
    if (regime === "PARABOLIC") {
      console.log(`[PAPER-V2] ${symbol}: CONTINUATION watch cancelled - went PARABOLIC`);
      this.activeWatches.delete(symbol);
      return;
    }
    
    const retestResult = checkContinuationRetest(klines, watch.startKlineIndex);
    
    if (retestResult.retestSeen && !watch.retestSeen) {
      watch.retestSeen = true;
      watch.retestCandleTime = candleTime;
      console.log(`[PAPER-V2] ${symbol}: EMA20 retest detected`);
    }
    
    if (retestResult.reclaimSeen && watch.retestSeen && !watch.reclaimSeen) {
      watch.reclaimSeen = true;
      console.log(`[PAPER-V2] ${symbol}: EMA reclaim after retest - triggering entry`);
      
      if (this.positions.size < PaperV2TradingEngine.MAX_POSITIONS) {
        const cachedKlines = this.klineCache.get(symbol);
        const avgAmplitude = this.calculateAvgAmplitude(klines);
        await this.openPosition(symbol, currentPrice, avgAmplitude, "GREEN", cachedKlines, "CONTINUATION_RETEST", "CONTINUATION");
        this.recordSignalTrigger(symbol, candleTime);
      }
      
      this.activeWatches.delete(symbol);
    }
  }
  
  private calculateAvgAmplitude(klines: { high: number; low: number; close: number }[]): number {
    if (klines.length < 10) return 0.02;
    const recent = klines.slice(-10);
    let sum = 0;
    for (const k of recent) {
      sum += (k.high - k.low) / k.close;
    }
    return sum / recent.length;
  }

  private requestClose(
    position: Position,
    symbol: string,
    actionType: string,
    qtyToClose: number,
    reason: string,
    indicators?: { ema10: number; ema20: number; rsi: number; dist20: number }
  ): { allowed: boolean; reason: string } {
    if (!position.id) {
      console.error(`[PAPER-V2] MISSING_POSITION_ID_CLOSE_BLOCKED: ${symbol} ${actionType}`);
      logTradeEvent({
        symbol, actionType: "MISSING_POSITION_ID_CLOSE_BLOCKED", account: "paper-v2",
        side: "LONG", positionId: "MISSING", qty: qtyToClose, notional: 0, partialNotionalUsd: 0,
        entryPrice: position.entryPrice, entryMark: position.entryPrice,
        price: position.markPrice, mark: position.markPrice, fee: 0,
        slippagePct: 0, tpMovePct: 0, estimatedCostUsd: 0, expectedProfitUsd: 0,
        realizedPnl: null, unrealizedPnl: 0,
        reason: `MISSING_POSITION_ID_CLOSE_BLOCKED: ${actionType}`,
        mode: position.entryMode,
        indicators: indicators || { ema10: 0, ema20: 0, rsi: 0, dist20: 0 },
        guardrail: { allowed: false, blockedBy: "MISSING_POSITION_ID", costEstimate: null, expectedProfit: null },
      });
      return { allowed: false, reason: "MISSING_POSITION_ID" };
    }

    if (position.status === "CLOSED") {
      console.log(`[PAPER-V2] ${symbol}: BLOCKED ${actionType} - position CLOSED [${position.id}]`);
      return { allowed: false, reason: `Position ${position.id} already CLOSED` };
    }
    if (position.status === "CLOSING") {
      console.log(`[PAPER-V2] ${symbol}: BLOCKED ${actionType} - position CLOSING [${position.id}]`);
      return { allowed: false, reason: `Position ${position.id} already CLOSING` };
    }
    if (position.qtyRemaining <= 0) {
      console.log(`[PAPER-V2] ${symbol}: BLOCKED ${actionType} - qtyRemaining=0 [${position.id}]`);
      return { allowed: false, reason: `Position ${position.id} qtyRemaining=0` };
    }

    if (position.exitFlags?.didSTOP) {
      console.log(`[PAPER-V2] ${symbol}: BLOCKED ${actionType} - didSTOP=true [${position.id}]`);
      return { allowed: false, reason: `Position ${position.id} already stopped` };
    }

    if (actionType === "CLOSE_STALL" && position.exitFlags?.didSTALL) {
      console.log(`[PAPER-V2] ${symbol}: BLOCKED ${actionType} - didSTALL=true [${position.id}]`);
      return { allowed: false, reason: `Position ${position.id} already stalled` };
    }

    return { allowed: true, reason: "OK" };
  }

  private async processExitPlan(symbol: string, currentPrice: number, candleTime: number): Promise<void> {
    const position = this.positions.get(symbol);
    if (!position || position.qtyRemaining <= 0) return;
    if (position.status === "CLOSED" || position.status === "CLOSING" || position.exitFlags?.didSTOP) {
      console.log(`[PAPER-V2] ${symbol}: Skipping exit plan - position terminal [${position.id}] status=${position.status} didSTOP=${position.exitFlags?.didSTOP}`);
      this.positions.delete(symbol);
      this.klineCache.delete(symbol);
      return;
    }
    
    const priceDiffPct = Math.abs((currentPrice - position.entryPrice) / position.entryPrice) * 100;
    if (priceDiffPct > 500) {
      console.error(`[PAPER-V2] REJECTED corrupt exit price for ${symbol}: price=${currentPrice.toFixed(6)}, entry=${position.entryPrice.toFixed(6)}, diff=${priceDiffPct.toFixed(1)}%`);
      return;
    }

    const klines = this.klineCache.get(symbol);
    const minKlines = Math.min(30, this.settings.exitPlan.lookbackPeak / 3);
    if (!klines || klines.length < minKlines) {
      console.warn(`[PAPER-V2] Exit plan skipped for ${symbol}: only ${klines?.length || 0} klines (need ${minKlines})`);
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

    const indicators = { ema10, ema20, rsi: 0, dist20: ema20 > 0 ? (currentPrice - ema20) / ema20 : 0 };

    if (currentPrice <= position.stopLossPrice) {
      const rc = this.requestClose(position, symbol, "CLOSE_STOP", position.qtyRemaining, "Stop loss", indicators);
      if (!rc.allowed) return;
      const slGuard = tryClose(position.id, symbol, "CLOSE_STOP", {
        symbol, positionId: position.id, action: "CLOSE_FULL", tpLevel: "STOP",
        entryPrice: position.entryPrice, exitPrice: position.stopLossPrice, qty: position.qtyRemaining,
        feeRate: this.settings.feeRate, side: "LONG",
      });
      if (!slGuard.allowed) {
        console.log(`[PAPER-V2] ${symbol}: STOP blocked by dedup [${position.id}] - ${slGuard.reason}`);
        return;
      }
      position.status = "CLOSING";
      const slApproval = this.approveClose(position.id, "STOP");
      await this.closePositionFull(symbol, position.stopLossPrice, 
        `Stop loss hit: mark=${currentPrice.toFixed(6)} <= SL=${position.stopLossPrice.toFixed(6)} [${position.id}]`, indicators, slApproval);
      return;
    }

    const peakZoneThreshold = peakHigh * (1 - ep.peakZoneBuffer);
    const inPeakZone = currentPrice >= peakZoneThreshold;

    if (!state.tp1Done && inPeakZone) {
      const sellQty = position.qtyRemaining * ep.tp1SellPct;
      const sellNotional = sellQty * currentPrice;
      if (sellQty >= ep.minQty && sellNotional >= PaperV2TradingEngine.MIN_CLOSE_NOTIONAL) {
        const tpMovePct = computeTpMovePct(position.entryPrice, currentPrice, "LONG");
        if (position.entryPrice <= 0 || tpMovePct < MIN_TP1_MOVE_PCT) {
          const throttleKey = `${position.id}:TP1_SKIP`;
          const lastLogged = this.blockedLogThrottle.get(throttleKey) || 0;
          if (Date.now() - lastLogged > 300000) {
            const skipReason = position.entryPrice <= 0
              ? "entry_missing: no entryPrice, blocking partial exits"
              : `TP1 move ${tpMovePct.toFixed(3)}% < min ${MIN_TP1_MOVE_PCT}%`;
            console.log(`[PAPER-V2] ${symbol}: TP1 skipped [${position.id}] - ${skipReason}`);
            this.blockedLogThrottle.set(throttleKey, Date.now());
          }
        } else {
          const rc = this.requestClose(position, symbol, "CLOSE_TP1", sellQty, "TP1", indicators);
          if (!rc.allowed) return;
          const guardResult = tryClose(position.id, symbol, "CLOSE_TP1", {
            symbol, positionId: position.id, action: "CLOSE_PARTIAL", tpLevel: "TP1",
            entryPrice: position.entryPrice, exitPrice: currentPrice, qty: sellQty,
            feeRate: this.settings.feeRate, side: "LONG",
          });
          if (!guardResult.allowed) {
            const throttleKey = `${position.id}:TP1`;
            const lastLogged = this.blockedLogThrottle.get(throttleKey) || 0;
            if (Date.now() - lastLogged > 60000) {
              console.log(`[PAPER-V2] ${symbol}: TP1 blocked [${position.id}] - ${guardResult.reason}`);
              logTradeEvent({
                symbol, actionType: "CLOSE_TP1_BLOCKED", account: "paper-v2",
                reason: guardResult.reason, positionId: position.id,
                entryPrice: position.entryPrice, entryMark: position.entryPrice,
                price: currentPrice, mark: currentPrice, qty: sellQty,
                partialNotionalUsd: sellNotional,
                tpMovePct: guardResult.tpMovePct, estimatedCostUsd: guardResult.estimatedCostUsd,
                expectedProfitUsd: guardResult.expectedProfitUsd,
                indicators,
                guardrail: { allowed: false, blockedBy: guardResult.reason, costEstimate: guardResult.estimatedCostUsd, expectedProfit: guardResult.expectedProfitUsd },
              });
              this.blockedLogThrottle.set(throttleKey, Date.now());
            }
          } else {
            const tp1Approval = this.approveClose(position.id, "TP1");
            await this.closePositionPartial(symbol, currentPrice, sellQty,
              `TP1: touched peak zone. mark=${currentPrice.toFixed(6)} >= peakHigh*(1-${ep.peakZoneBuffer*100}%)=${peakZoneThreshold.toFixed(6)}, peakHigh=${peakHigh.toFixed(6)} [${position.id}]`,
              "TP1", indicators, guardResult, tp1Approval);
            state.tp1Done = true;
            if (!position.exitFlags) position.exitFlags = {};
            position.exitFlags.didTP1 = true;
            state.runnerMode = true;
            state.peakZonePrice = peakHigh;
            state.peakZoneTime = candleTime;
            state.lastActionCandleTime = candleTime;
            await this.savePosition(position);
            return;
          }
        }
      }
    }

    const belowEma20 = lastClose < ema20;
    if (belowEma20) {
      state.stallCount++;
    } else {
      state.stallCount = 0;
    }

    if (!state.stallDone && !state.tp1Done && state.stallCount >= ep.stallBars && position.unrealizedPnl > 0) {
      const rc = this.requestClose(position, symbol, "CLOSE_STALL", position.qtyRemaining, "STALL", indicators);
      if (!rc.allowed) return;
      const sellQty = position.qtyRemaining * ep.stallExitPct;
      const sellNotional = sellQty * currentPrice;
      const recentClosesStr = state.recentCloses.slice(-ep.stallBars).map(c => c.toFixed(4)).join(", ");
      if (sellQty >= ep.minQty && sellNotional >= PaperV2TradingEngine.MIN_CLOSE_NOTIONAL) {
        const guardResult = tryClose(position.id, symbol, "CLOSE_STALL", {
          symbol, positionId: position.id, action: "CLOSE_PARTIAL", tpLevel: "STALL",
          entryPrice: position.entryPrice, exitPrice: currentPrice, qty: sellQty,
          feeRate: this.settings.feeRate, side: "LONG",
        });
        if (!guardResult.allowed) {
          const throttleKey = `${position.id}:STALL`;
          const lastLogged = this.blockedLogThrottle.get(throttleKey) || 0;
          if (Date.now() - lastLogged > 60000) {
            console.log(`[PAPER-V2] ${symbol}: STALL blocked [${position.id}] - ${guardResult.reason}`);
            this.blockedLogThrottle.set(throttleKey, Date.now());
          }
        } else {
          const stallApproval = this.approveClose(position.id, "STALL");
          await this.closePositionPartial(symbol, currentPrice, sellQty,
            `STALL: ${ep.stallBars} bars close below EMA20. EMA20=${ema20.toFixed(6)}, closes=[${recentClosesStr}] [${position.id}]`, "STALL", indicators, guardResult, stallApproval);
          state.stallDone = true;
          if (!position.exitFlags) position.exitFlags = {};
          position.exitFlags.didSTALL = true;
          state.lastActionCandleTime = candleTime;
          await this.savePosition(position);
          return;
        }
      } else if (position.qtyRemaining > 0 && position.qtyRemaining * currentPrice < PaperV2TradingEngine.MIN_CLOSE_NOTIONAL) {
        const stallFullGuard = tryClose(position.id, symbol, "CLOSE_STALL_FULL", {
          symbol, positionId: position.id, action: "CLOSE_FULL", tpLevel: "STALL",
          entryPrice: position.entryPrice, exitPrice: currentPrice, qty: position.qtyRemaining,
          feeRate: this.settings.feeRate, side: "LONG",
        });
        if (!stallFullGuard.allowed) {
          console.log(`[PAPER-V2] ${symbol}: STALL full blocked [${position.id}] - ${stallFullGuard.reason}`);
          return;
        }
        const stallFullApproval = this.approveClose(position.id, "STALL_FULL");
        await this.closePositionFull(symbol, currentPrice,
          `STALL EXIT (full): remaining notional too small. EMA20=${ema20.toFixed(6)} [${position.id}]`, indicators, stallFullApproval);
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
          const sellNotional = sellQty * currentPrice;
          if (sellQty >= ep.minQty && sellNotional >= PaperV2TradingEngine.MIN_CLOSE_NOTIONAL) {
            const rc = this.requestClose(position, symbol, "CLOSE_TP2", sellQty, "TP2", indicators);
            if (!rc.allowed) return;
            const guardResult = tryClose(position.id, symbol, "CLOSE_TP2", {
              symbol, positionId: position.id, action: "CLOSE_PARTIAL", tpLevel: "TP2",
              entryPrice: position.entryPrice, exitPrice: currentPrice, qty: sellQty,
              feeRate: this.settings.feeRate, side: "LONG",
            });
            if (!guardResult.allowed) {
              const throttleKey = `${position.id}:TP2`;
              const lastLogged = this.blockedLogThrottle.get(throttleKey) || 0;
              if (Date.now() - lastLogged > 60000) {
                console.log(`[PAPER-V2] ${symbol}: TP2 blocked [${position.id}] - ${guardResult.reason}`);
                this.blockedLogThrottle.set(throttleKey, Date.now());
              }
            } else {
              const tp2Approval = this.approveClose(position.id, "TP2");
              await this.closePositionPartial(symbol, currentPrice, sellQty,
                `TP2: EMA20 retest held + second peak touch. mark=${currentPrice.toFixed(6)}, EMA20=${ema20.toFixed(6)} [${position.id}]`, "TP2", indicators, guardResult, tp2Approval);
              state.tp2Done = true;
              if (!position.exitFlags) position.exitFlags = {};
              position.exitFlags.didTP2 = true;
              state.lastActionCandleTime = candleTime;
              await this.savePosition(position);
              return;
            }
          }
        }
      }
    }

    if (state.runnerMode && position.qtyRemaining > 0) {
      if (position.exitFlags?.didRUNNER) {
        return;
      }

      const runnerGuard = (reason: string) => tryClose(position.id, symbol, "CLOSE_RUNNER", {
        symbol, positionId: position.id, action: "CLOSE_FULL", tpLevel: "RUNNER",
        entryPrice: position.entryPrice, exitPrice: currentPrice, qty: position.qtyRemaining,
        feeRate: this.settings.feeRate, side: "LONG",
      });

      if (lastClose < ema20) {
        const rc = this.requestClose(position, symbol, "CLOSE_RUNNER", position.qtyRemaining, "RUNNER EMA20", indicators);
        if (!rc.allowed) return;
        const guard = runnerGuard("EMA20");
        if (!guard.allowed) {
          console.log(`[PAPER-V2] ${symbol}: RUNNER blocked by dedup [${position.id}] - ${guard.reason}`);
          return;
        }
        const runnerEma20Approval = this.approveClose(position.id, "RUNNER_EMA20");
        await this.closePositionFull(symbol, currentPrice,
          `RUNNER: close < EMA20 hard exit. close=${lastClose.toFixed(6)}, EMA20=${ema20.toFixed(6)} [${position.id}]`, indicators, runnerEma20Approval);
        return;
      }

      const confirmBars = ep.runnerConfirmBars;
      if (lastClose < ema10) {
        let confirmCount = 1;
        for (let i = klines.length - 2; i >= Math.max(0, klines.length - confirmBars); i--) {
          if (klines[i].close < ema10) confirmCount++;
        }
        if (confirmCount >= confirmBars) {
          const rc = this.requestClose(position, symbol, "CLOSE_RUNNER", position.qtyRemaining, "RUNNER EMA10", indicators);
          if (!rc.allowed) return;
          const guard = runnerGuard("EMA10");
          if (!guard.allowed) {
            console.log(`[PAPER-V2] ${symbol}: RUNNER blocked by dedup [${position.id}] - ${guard.reason}`);
            return;
          }
          const runnerEma10Approval = this.approveClose(position.id, "RUNNER_EMA10");
          await this.closePositionFull(symbol, currentPrice,
            `RUNNER: close < EMA10 confirmed (${confirmCount}/${confirmBars} bars). close=${lastClose.toFixed(6)}, EMA10=${ema10.toFixed(6)} [${position.id}]`, indicators, runnerEma10Approval);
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
    klines?: Kline[],
    entryMode: EntryMode = "PRE_PUMP_CONFIRM",
    regime: Regime = "PRE_PUMP"
  ): Promise<void> {
    const capitalForTrade = PaperV2TradingEngine.MAX_PER_POSITION;
    const fixedLeverage = PaperV2TradingEngine.FIXED_LEVERAGE;
    
    if (this.cash < capitalForTrade) {
      console.log(`[PAPER-V2] Skip ${symbol}: insufficient cash ($${this.cash.toFixed(2)} < $${capitalForTrade})`);
      return;
    }

    if (this.positions.size >= PaperV2TradingEngine.MAX_POSITIONS) {
      console.log(`[PAPER-V2] Skip ${symbol}: max positions reached (${PaperV2TradingEngine.MAX_POSITIONS})`);
      return;
    }

    const stopDistancePct = Math.max(avgAmplitude * 2, this.settings.minStopLossPct);
    const takeProfitPct = stopDistancePct * this.settings.takeProfitRR;

    const positionNotional = capitalForTrade * fixedLeverage;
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
      leverage: fixedLeverage,
      unrealizedPnl: 0,
      unrealizedPnlPercent: 0,
      stopLossPrice: entryPrice * (1 - stopDistancePct),
      takeProfitPrice: entryPrice * (1 + takeProfitPct),
      openedAt: Date.now(),
      signalReason: entryMode === "CONTINUATION_RETEST" ? "Continuation retest" : (signalColor === "YELLOW" ? "Confirm signal" : "Ready signal"),
      exitPlan: exitPlanState,
      entryMode,
      currentRegime: regime,
      source: "AUTO" as const,
      status: "OPEN",
      exitFlags: {},
      marginUsed: marginRequired,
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
    await this.savePosition(position);
    await this.saveTrade(trade);
    this.scheduleSave();

    const openSlippagePct = position.markPrice > 0 && position.markPrice !== entryPrice
      ? Math.abs((entryPrice - position.markPrice) / position.markPrice) * 100
      : 0;
    recordOpenResult(symbol, openSlippagePct);

    const openCashDelta = -(marginRequired + fee);
    logTradeEvent({
      symbol, actionType: "OPEN", account: "paper-v2",
      side: "LONG", positionId: position.id, qty, notional: actualNotional,
      partialNotionalUsd: actualNotional,
      entryPrice, entryMark: entryPrice,
      price: entryPrice, mark: entryPrice, fee,
      slippagePct: openSlippagePct, tpMovePct: 0,
      estimatedCostUsd: actualNotional * (this.settings.feeRate * 2 + 0.002 * 2),
      expectedProfitUsd: 0,
      realizedPnl: null,
      unrealizedPnl: 0,
      cashDeltaUsd: openCashDelta,
      reason: position.signalReason, mode: entryMode,
      indicators: { ema10, ema20, rsi: 0, dist20: ema20 > 0 ? (entryPrice - ema20) / ema20 : 0 },
      guardrail: { allowed: true, blockedBy: null, costEstimate: null, expectedProfit: null },
    });

    console.log(`[PAPER-V2] Opened ${symbol}: qty=${qty.toFixed(6)}, entry=${entryPrice.toFixed(6)}, capital=$${capitalForTrade.toFixed(2)}`);

    notifyOpenPosition({
      strategy: "intel",
      version: "v2",
      side: "LONG",
      symbol,
      entryPrice,
      size: qty,
      signal: `${entryMode} / ${signalColor}`,
      timestamp: new Date().toISOString(),
      tradeId: trade.id,
      positionId: position.id,
    }).catch(() => {});
  }

  private approveClose(positionId: string, actionType: string): string {
    const key = `${positionId}:${actionType}:${Date.now()}`;
    this.approvedCloseKeys.add(key);
    setTimeout(() => this.approvedCloseKeys.delete(key), 10000);
    return key;
  }

  private consumeApproval(approvalKey: string | undefined, symbol: string, positionId: string, actionType: string): boolean {
    if (!approvalKey || !this.approvedCloseKeys.has(approvalKey)) {
      console.error(`[PAPER-V2] BYPASS_CLOSE_BLOCKED: ${symbol} ${positionId} ${actionType} - no dedup approval. Refusing to execute close.`);
      logTradeEvent({
        symbol, actionType: "BYPASS_CLOSE_BLOCKED", account: "paper-v2",
        side: "LONG", positionId, qty: 0, notional: 0, partialNotionalUsd: 0,
        entryPrice: 0, entryMark: 0, price: 0, mark: 0, fee: 0,
        slippagePct: 0, tpMovePct: 0, estimatedCostUsd: 0, expectedProfitUsd: 0,
        realizedPnl: null, unrealizedPnl: 0,
        reason: `BYPASS_CLOSE_BLOCKED: ${actionType} attempted without tryClose approval`,
        mode: "PRE_PUMP_CONFIRM" as any,
        indicators: { ema10: 0, ema20: 0, rsi: 0, dist20: 0 },
        guardrail: { allowed: false, blockedBy: "BYPASS_CLOSE_BLOCKED", costEstimate: null, expectedProfit: null },
      });
      return false;
    }
    this.approvedCloseKeys.delete(approvalKey);
    return true;
  }

  private async closePositionPartial(symbol: string, decisionPrice: number, sellQty: number, reason: string, tpLevel: string = "", indicators?: { ema10: number; ema20: number; rsi: number; dist20: number }, guardResult?: CloseResult, approvalKey?: string): Promise<void> {
    const position = this.positions.get(symbol);
    if (!position) return;

    if (!this.consumeApproval(approvalKey, symbol, position.id, `CLOSE_${tpLevel || "PARTIAL"}`)) return;

    const actualSellQty = Math.min(sellQty, position.qtyRemaining);
    if (actualSellQty <= 0) return;

    const estimatedNotional = actualSellQty * decisionPrice;
    if (estimatedNotional < PaperV2TradingEngine.MIN_CLOSE_NOTIONAL) {
      console.log(`[PAPER-V2] ${symbol}: Partial close skipped - notional $${estimatedNotional.toFixed(2)} below min $${PaperV2TradingEngine.MIN_CLOSE_NOTIONAL}`);
      return;
    }

    const { price: fillPrice, slippagePct: rawSlippage } = await getExecutionPrice(symbol, "SELL", estimatedNotional, decisionPrice);
    const slippagePct = rawSlippage;

    const closeNotional = actualSellQty * fillPrice;
    const pnl = (fillPrice - position.entryPrice) * actualSellQty;
    const fee = closeNotional * this.settings.feeRate;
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
      price: fillPrice,
      qty: actualSellQty,
      notional: closeNotional,
      fee,
      pnl: netPnl,
      reason: `${reason} | slip=${slippagePct.toFixed(3)}%`,
    };

    this.trades.push(trade);
    await this.savePosition(position);
    await this.saveTrade(trade);
    this.scheduleSave();

    const absSlipPct = Math.abs(slippagePct);
    const closeCashDelta = marginReleased + netPnl;
    recordCloseResult(symbol, position.id, tpLevel, netPnl, absSlipPct);
    logTradeEvent({
      symbol, actionType: `CLOSE_${tpLevel || "PARTIAL"}`, account: "paper-v2",
      side: "LONG", positionId: position.id, qty: actualSellQty,
      notional: closeNotional, partialNotionalUsd: closeNotional,
      entryPrice: position.entryPrice, entryMark: position.entryPrice,
      price: fillPrice, mark: decisionPrice, fee,
      slippagePct: absSlipPct,
      tpMovePct: guardResult?.tpMovePct || computeTpMovePct(position.entryPrice, fillPrice, "LONG"),
      estimatedCostUsd: guardResult?.estimatedCostUsd || 0,
      expectedProfitUsd: guardResult?.expectedProfitUsd || pnl,
      realizedPnl: netPnl, unrealizedPnl: position.unrealizedPnl,
      cashDeltaUsd: closeCashDelta,
      reason, mode: position.entryMode,
      indicators: indicators || { ema10: 0, ema20: 0, rsi: 0, dist20: 0 },
      guardrail: {
        allowed: true, blockedBy: null,
        costEstimate: guardResult?.estimatedCostUsd || null,
        expectedProfit: guardResult?.expectedProfitUsd || null,
      },
    });

    console.log(`[PAPER-V2] Partial close ${symbol}: qty=${actualSellQty.toFixed(6)}, decisionMark=${decisionPrice.toFixed(6)}, fillPrice=${fillPrice.toFixed(6)}, slip=${slippagePct.toFixed(3)}%, pnl=${netPnl.toFixed(2)}`);

    notifyClosePosition({
      strategy: "intel", version: "v2", side: "LONG", symbol,
      entryPrice: position.entryPrice, exitPrice: fillPrice, size: actualSellQty,
      pnl: netPnl, reason, closeType: tpLevel || "PARTIAL",
      timestamp: new Date().toISOString(), tradeId: trade.id, positionId: position.id,
    }).catch(() => {});

    if (position.qtyRemaining <= this.settings.exitPlan.minQty || position.qtyRemaining * fillPrice < PaperV2TradingEngine.MIN_CLOSE_NOTIONAL) {
      const dustGuard = tryClose(position.id, symbol, "CLOSE_DUST", {
        symbol, positionId: position.id, action: "CLOSE_FULL", tpLevel: "DUST",
        entryPrice: position.entryPrice, exitPrice: fillPrice, qty: position.qtyRemaining,
        feeRate: this.settings.feeRate, side: "LONG",
      });
      if (dustGuard.allowed) {
        const rc = this.requestClose(position, symbol, "CLOSE_DUST", position.qtyRemaining, "Dust cleanup", indicators);
        if (rc.allowed) {
          const dustApproval = this.approveClose(position.id, "DUST");
          await this.closePositionFull(symbol, fillPrice, `Remaining qty/notional below minimum - full exit [${position.id}]`, indicators, dustApproval);
        }
      }
    }
  }

  private async closePositionFull(symbol: string, decisionPrice: number, reason: string, indicators?: { ema10: number; ema20: number; rsi: number; dist20: number }, approvalKey?: string): Promise<void> {
    const position = this.positions.get(symbol);
    if (!position) return;

    if (!this.consumeApproval(approvalKey, symbol, position.id, "CLOSE_FULL")) return;

    const remainingQty = position.qtyRemaining;
    if (remainingQty <= 0) {
      this.positions.delete(symbol);
      await this.deletePosition(symbol);
      return;
    }

    const estimatedNotional = remainingQty * decisionPrice;
    const { price: fillPrice, slippagePct } = await getExecutionPrice(symbol, "SELL", estimatedNotional, decisionPrice);

    const closeNotional = remainingQty * fillPrice;
    const pnl = (fillPrice - position.entryPrice) * remainingQty;
    const fee = closeNotional * this.settings.feeRate;
    const netPnl = pnl - fee;

    const tpMovePct = computeTpMovePct(position.entryPrice, fillPrice, "LONG");

    const proportionRemaining = remainingQty / position.qty;
    const marginReleased = (position.notional / position.leverage) * proportionRemaining;
    
    this.cash += marginReleased + netPnl;
    this.realizedPnl += netPnl;

    this.totalClosedTrades++;
    
    const totalPnl = (fillPrice - position.entryPrice) * position.qty;
    if (totalPnl > 0) this.winningTrades++;

    const trade: Trade = {
      id: `trade-${++this.tradeCounter}`,
      timestamp: Date.now(),
      symbol,
      action: "CLOSE",
      price: fillPrice,
      qty: remainingQty,
      notional: closeNotional,
      fee,
      pnl: netPnl,
      reason: `${reason} | slip=${slippagePct.toFixed(3)}%`,
    };

    this.trades.push(trade);

    const absSlipPct = Math.abs(slippagePct);
    const fullCloseCashDelta = marginReleased + netPnl;
    recordCloseResult(symbol, position.id, "FULL", netPnl, absSlipPct);
    logTradeEvent({
      symbol, actionType: "CLOSE_FULL", account: "paper-v2",
      side: "LONG", positionId: position.id, qty: remainingQty,
      notional: closeNotional, partialNotionalUsd: closeNotional,
      entryPrice: position.entryPrice, entryMark: position.entryPrice,
      price: fillPrice, mark: decisionPrice, fee,
      slippagePct: absSlipPct, tpMovePct,
      estimatedCostUsd: closeNotional * (this.settings.feeRate * 2 + 0.002 * 2),
      expectedProfitUsd: pnl,
      realizedPnl: netPnl, unrealizedPnl: 0,
      cashDeltaUsd: fullCloseCashDelta,
      reason, mode: position.entryMode,
      indicators: indicators || { ema10: 0, ema20: 0, rsi: 0, dist20: 0 },
      guardrail: { allowed: true, blockedBy: null, costEstimate: null, expectedProfit: null },
    });

    position.qtyRemaining = 0;
    position.status = "CLOSED";
    position.closedAt = Date.now();

    if (!position.exitFlags) position.exitFlags = {};
    if (reason.includes("Stop loss")) position.exitFlags.didSTOP = true;
    else if (reason.includes("Overheat")) position.exitFlags.didOVERHEAT = true;
    else if (reason.includes("RUNNER")) position.exitFlags.didRUNNER = true;
    else if (reason.includes("STALL")) position.exitFlags.didSTALL = true;
    else if (reason.includes("dust") || reason.includes("minimum")) position.exitFlags.didDUST = true;

    this.positions.delete(symbol);
    this.klineCache.delete(symbol);
    
    await this.deletePosition(symbol);
    await this.saveTrade(trade);
    this.scheduleSave();
    
    console.log(`[PAPER-V2] Full close ${symbol}: qty=${remainingQty.toFixed(6)}, decisionMark=${decisionPrice.toFixed(6)}, fillPrice=${fillPrice.toFixed(6)}, slip=${slippagePct.toFixed(3)}%, pnl=${netPnl.toFixed(2)}`);

    notifyClosePosition({
      strategy: "intel", version: "v2", side: "LONG", symbol,
      entryPrice: position.entryPrice, exitPrice: fillPrice, size: remainingQty,
      pnl: netPnl, reason, closeType: "FULL",
      timestamp: new Date().toISOString(), tradeId: trade.id, positionId: position.id,
    }).catch(() => {});
  }

  async updateMarkPrices(prices: Map<string, string>): Promise<void> {
    const entries = Array.from(this.positions.entries());
    const now = Date.now();
    for (const [symbol, position] of entries) {
      const markPriceStr = prices.get(symbol);
      if (!markPriceStr) continue;

      const markPrice = parseFloat(markPriceStr);
      
      // CRITICAL: Price sanity check - reject prices that are too far from entry
      // This prevents corrupt P&L from mock data (e.g., $10 default when real price is $0.13)
      const priceDiffPct = Math.abs((markPrice - position.entryPrice) / position.entryPrice) * 100;
      if (priceDiffPct > 500) { // More than 5x difference - definitely corrupt data
        console.error(`[PAPER-V2] REJECTED corrupt price for ${symbol}: mark=${markPrice.toFixed(6)}, entry=${position.entryPrice.toFixed(6)}, diff=${priceDiffPct.toFixed(1)}%`);
        continue;
      }
      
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
    
    // CRITICAL: Price sanity check - reject prices that are too far from entry
    const priceDiffPct = Math.abs((currentPrice - position.entryPrice) / position.entryPrice) * 100;
    if (priceDiffPct > 500) { // More than 5x difference - definitely corrupt data
      console.error(`[PAPER-V2] REJECTED corrupt kline price for ${symbol}: close=${currentPrice.toFixed(6)}, entry=${position.entryPrice.toFixed(6)}, diff=${priceDiffPct.toFixed(1)}%`);
      return;
    }
    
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
      console.warn(`[PAPER-V2] No cached klines for fallback on ${symbol}`);
      return;
    }

    const lastKline = klines[klines.length - 1];
    const currentPrice = position.markPrice || lastKline.close;
    
    console.log(`[PAPER-V2] Fallback exit processing for ${symbol} with cached klines (${klines.length} bars), price=${currentPrice.toFixed(6)}`);
    
    await this.processExitPlan(symbol, currentPrice, lastKline.openTime);
  }

  getPositionSymbols(): string[] {
    return Array.from(this.positions.keys());
  }

  hasPosition(symbol: string): boolean {
    return this.positions.has(symbol);
  }

  async manualOpen(
    symbol: string,
    leverage: number,
    inputType: "NOTIONAL" | "MARGIN",
    amountUSDT: number,
    markPrice: number,
    slPct?: number,
    tpPct?: number
  ): Promise<{ ok: boolean; error?: string; position?: Position; trade?: Trade }> {
    const fixedLeverage = PaperV2TradingEngine.FIXED_LEVERAGE;
    const maxMarginPerPosition = PaperV2TradingEngine.MAX_PER_POSITION;

    let notional = inputType === "NOTIONAL" ? amountUSDT : amountUSDT * fixedLeverage;
    let marginRequired = notional / fixedLeverage;

    if (marginRequired > maxMarginPerPosition) {
      marginRequired = maxMarginPerPosition;
      notional = marginRequired * fixedLeverage;
    }

    const fee = notional * this.settings.feeRate;

    if (marginRequired + fee > this.cash) {
      return { ok: false, error: `Insufficient capital: need $${(marginRequired + fee).toFixed(2)}, have $${this.cash.toFixed(2)}` };
    }

    if (this.positions.size >= PaperV2TradingEngine.MAX_POSITIONS) {
      return { ok: false, error: `Max positions reached (${PaperV2TradingEngine.MAX_POSITIONS})` };
    }

    if (this.positions.has(symbol)) {
      return { ok: false, error: `Position already exists for ${symbol}. Use add to increase position.` };
    }

    this.cash -= marginRequired + fee;

    const qty = notional / markPrice;
    const stopLossPrice = slPct ? markPrice * (1 - slPct / 100) : 0;
    const takeProfitPrice = tpPct ? markPrice * (1 + tpPct / 100) : 0;

    const exitPlanState: ExitPlanState = {
      tp1Done: false,
      tp2Done: false,
      stallDone: false,
      runnerMode: false,
      peakHigh: markPrice,
      peakZonePrice: null,
      peakZoneTime: null,
      retestTime: null,
      stallCount: 0,
      lastActionCandleTime: 0,
      lastKlineUpdateMs: Date.now(),
      ema10: markPrice,
      ema20: markPrice,
      recentCloses: [markPrice],
    };

    const position: Position = {
      id: `pos-${++this.tradeCounter}`,
      symbol,
      side: "LONG",
      entryPrice: markPrice,
      markPrice,
      qty,
      qtyRemaining: qty,
      notional,
      leverage: fixedLeverage,
      unrealizedPnl: 0,
      unrealizedPnlPercent: 0,
      stopLossPrice,
      takeProfitPrice,
      openedAt: Date.now(),
      signalReason: "Manual order",
      exitPlan: exitPlanState,
      entryMode: "NONE",
      currentRegime: "PRE_PUMP",
      source: "MANUAL",
      slPct,
      tpPct,
    };

    this.positions.set(symbol, position);

    const trade: Trade = {
      id: `trade-${this.tradeCounter}`,
      timestamp: Date.now(),
      symbol,
      action: "OPEN_MANUAL",
      price: markPrice,
      qty,
      notional,
      fee,
      pnl: null,
      reason: `Manual open | Lev: ${fixedLeverage}x | Notional: $${notional.toFixed(2)} | Margin: $${marginRequired.toFixed(2)}${slPct ? ` | SL: ${slPct}%` : ""}${tpPct ? ` | TP: ${tpPct}%` : ""}`,
      source: "MANUAL",
    };

    this.trades.push(trade);
    await this.savePosition(position);
    await this.saveTrade(trade);
    this.scheduleSave();

    console.log(`[PAPER-V2] Manual open ${symbol}: qty=${qty.toFixed(6)}, price=${markPrice.toFixed(6)}, leverage=${leverage}x`);
    return { ok: true, position, trade };
  }

  async manualAdd(
    symbol: string,
    inputType: "NOTIONAL" | "MARGIN",
    amountUSDT: number,
    markPrice: number
  ): Promise<{ ok: boolean; error?: string; position?: Position; trade?: Trade }> {
    const position = this.positions.get(symbol);
    if (!position) {
      return { ok: false, error: `No position exists for ${symbol}` };
    }

    if (position.source === "AUTO") {
      return { ok: false, error: `Cannot manually add to auto position ${symbol}` };
    }

    const fixedLeverage = PaperV2TradingEngine.FIXED_LEVERAGE;
    const maxMarginPerPosition = PaperV2TradingEngine.MAX_PER_POSITION;
    
    const currentMargin = position.notional / position.leverage;
    const remainingMargin = maxMarginPerPosition - currentMargin;
    
    if (remainingMargin <= 0) {
      return { ok: false, error: `Position already at max margin ($${maxMarginPerPosition})` };
    }

    let notional = inputType === "NOTIONAL" ? amountUSDT : amountUSDT * fixedLeverage;
    let marginRequired = notional / fixedLeverage;

    if (marginRequired > remainingMargin) {
      marginRequired = remainingMargin;
      notional = marginRequired * fixedLeverage;
    }

    const fee = notional * this.settings.feeRate;

    if (marginRequired + fee > this.cash) {
      return { ok: false, error: `Insufficient capital: need $${(marginRequired + fee).toFixed(2)}, have $${this.cash.toFixed(2)}` };
    }

    this.cash -= marginRequired + fee;

    const addQty = notional / markPrice;
    const totalQty = position.qty + addQty;
    const newAvgEntry = (position.entryPrice * position.qty + markPrice * addQty) / totalQty;

    position.entryPrice = newAvgEntry;
    position.qty = totalQty;
    position.qtyRemaining += addQty;
    position.notional += notional;
    position.markPrice = markPrice;
    position.unrealizedPnl = (markPrice - newAvgEntry) * position.qtyRemaining;
    position.unrealizedPnlPercent = ((markPrice - newAvgEntry) / newAvgEntry) * 100;

    if (position.slPct) {
      position.stopLossPrice = newAvgEntry * (1 - position.slPct / 100);
    }
    if (position.tpPct) {
      position.takeProfitPrice = newAvgEntry * (1 + position.tpPct / 100);
    }

    const trade: Trade = {
      id: `trade-${++this.tradeCounter}`,
      timestamp: Date.now(),
      symbol,
      action: "ADD_MANUAL",
      price: markPrice,
      qty: addQty,
      notional,
      fee,
      pnl: null,
      reason: `Manual add | New avg: $${newAvgEntry.toFixed(6)} | Total qty: ${totalQty.toFixed(6)}`,
      source: "MANUAL",
    };

    this.trades.push(trade);
    await this.savePosition(position);
    await this.saveTrade(trade);
    this.scheduleSave();

    console.log(`[PAPER-V2] Manual add ${symbol}: addQty=${addQty.toFixed(6)}, newAvgEntry=${newAvgEntry.toFixed(6)}`);
    return { ok: true, position, trade };
  }

  async manualClose(
    symbol: string,
    closePct: number,
    markPrice: number
  ): Promise<{ ok: boolean; error?: string; position?: Position; trade?: Trade }> {
    const position = this.positions.get(symbol);
    if (!position) {
      return { ok: false, error: `No position exists for ${symbol}` };
    }

    if (position.source !== "MANUAL") {
      return { ok: false, error: `Cannot manually close auto position ${symbol}` };
    }

    const closeQty = position.qtyRemaining * closePct;
    if (closeQty <= 0) {
      return { ok: false, error: "Nothing to close" };
    }

    const pnl = (markPrice - position.entryPrice) * closeQty;
    const fee = closeQty * markPrice * this.settings.feeRate;
    const netPnl = pnl - fee;

    const proportionSold = closeQty / position.qty;
    const marginReleased = (position.notional / position.leverage) * proportionSold;

    this.cash += marginReleased + netPnl;
    this.realizedPnl += netPnl;
    position.qtyRemaining -= closeQty;

    const isFullClose = closePct >= 1 || position.qtyRemaining <= this.settings.exitPlan.minQty;
    const action = isFullClose ? "CLOSE_MANUAL_ALL" : "CLOSE_MANUAL_PARTIAL";

    if (isFullClose) {
      this.totalClosedTrades++;
      const totalPnl = (markPrice - position.entryPrice) * position.qty;
      if (totalPnl > 0) this.winningTrades++;
    }

    const trade: Trade = {
      id: `trade-${++this.tradeCounter}`,
      timestamp: Date.now(),
      symbol,
      action,
      price: markPrice,
      qty: closeQty,
      notional: closeQty * markPrice,
      fee,
      pnl: netPnl,
      reason: `Manual close ${(closePct * 100).toFixed(0)}% | PnL: $${netPnl.toFixed(2)}`,
      source: "MANUAL",
    };

    this.trades.push(trade);
    await this.saveTrade(trade);
    this.scheduleSave();

    if (isFullClose) {
      this.positions.delete(symbol);
      await this.deletePosition(symbol);
      console.log(`[PAPER-V2] Manual full close ${symbol}: qty=${closeQty.toFixed(6)}, pnl=${netPnl.toFixed(2)}`);
      return { ok: true, trade };
    } else {
      await this.savePosition(position);
      console.log(`[PAPER-V2] Manual partial close ${symbol}: qty=${closeQty.toFixed(6)}, pnl=${netPnl.toFixed(2)}, remaining=${position.qtyRemaining.toFixed(6)}`);
      return { ok: true, position, trade };
    }
  }

  async manualCloseAll(markPrices: Map<string, number>): Promise<{ ok: boolean; closedCount: number; totalPnl: number }> {
    let closedCount = 0;
    let totalPnl = 0;

    const symbols = Array.from(this.positions.keys());
    for (const symbol of symbols) {
      const markPrice = markPrices.get(symbol);
      if (!markPrice) continue;

      const result = await this.manualClose(symbol, 1.0, markPrice);
      if (result.ok && result.trade?.pnl) {
        closedCount++;
        totalPnl += result.trade.pnl;
      }
    }

    return { ok: true, closedCount, totalPnl };
  }

  getWeeklySummary(weekStart: Date, weekEnd: Date): import("@shared/schema").WeeklySummary {
    const tradesThisWeek = this.trades.filter(t => {
      return t.timestamp >= weekStart.getTime() && t.timestamp < weekEnd.getTime();
    });

    const closedTrades = tradesThisWeek.filter(t => 
      t.action === "CLOSE" || t.action === "CLOSE_PARTIAL" || 
      t.action === "CLOSE_MANUAL_ALL" || t.action === "CLOSE_MANUAL_PARTIAL"
    );

    const wins = closedTrades.filter(t => t.pnl && t.pnl > 0);
    const losses = closedTrades.filter(t => t.pnl && t.pnl < 0);

    const totalWin = wins.reduce((sum, t) => sum + (t.pnl || 0), 0);
    const totalLoss = Math.abs(losses.reduce((sum, t) => sum + (t.pnl || 0), 0));
    const fees = tradesThisWeek.reduce((sum, t) => sum + t.fee, 0);
    const realizedPnl = closedTrades.reduce((sum, t) => sum + (t.pnl || 0), 0);

    const symbolPnl = new Map<string, number>();
    for (const t of closedTrades) {
      if (t.pnl) {
        symbolPnl.set(t.symbol, (symbolPnl.get(t.symbol) || 0) + t.pnl);
      }
    }

    const sortedSymbols = Array.from(symbolPnl.entries()).sort((a, b) => b[1] - a[1]);
    const topWinners = sortedSymbols.filter(s => s[1] > 0).slice(0, 3).map(([symbol, pnl]) => ({ symbol, pnl }));
    const topLosers = sortedSymbols.filter(s => s[1] < 0).slice(-3).reverse().map(([symbol, pnl]) => ({ symbol, pnl }));

    const equityCurve: { t: number; equity: number }[] = [];
    let runningEquity = this.settings.initialEquityUSDT;
    for (const t of tradesThisWeek) {
      if (t.pnl !== null) {
        runningEquity += t.pnl;
      }
      runningEquity -= t.fee;
      equityCurve.push({ t: t.timestamp, equity: runningEquity });
    }

    let unrealizedPnl = 0;
    const positionList = Array.from(this.positions.values());
    for (const pos of positionList) {
      unrealizedPnl += pos.unrealizedPnl;
    }

    const currentEquity = this.cash + unrealizedPnl;
    const startEquity = this.settings.initialEquityUSDT;
    const weekReturnPct = ((currentEquity - startEquity) / startEquity) * 100;

    return {
      weekStart: weekStart.toISOString().split("T")[0],
      weekEnd: weekEnd.toISOString().split("T")[0],
      startEquity,
      endEquity: currentEquity,
      weekReturnPct,
      realizedPnl,
      unrealizedPnl,
      fees,
      tradesCount: tradesThisWeek.length,
      winRate: closedTrades.length > 0 ? wins.length / closedTrades.length : 0,
      avgWin: wins.length > 0 ? totalWin / wins.length : 0,
      avgLoss: losses.length > 0 ? totalLoss / losses.length : 0,
      profitFactor: totalLoss > 0 ? totalWin / totalLoss : totalWin > 0 ? Infinity : 0,
      maxDrawdownPct: 0,
      topWinners,
      topLosers,
      equityCurve,
      trades: tradesThisWeek,
    };
  }

  getAvailableWeeks(weeksBack: number): { weekStart: string; weekEnd: string }[] {
    const weeks: { weekStart: string; weekEnd: string }[] = [];
    const now = new Date();
    
    for (let i = 0; i < weeksBack; i++) {
      const weekEnd = new Date(now);
      weekEnd.setDate(now.getDate() - now.getDay() - i * 7);
      weekEnd.setHours(23, 59, 59, 999);
      
      const weekStart = new Date(weekEnd);
      weekStart.setDate(weekEnd.getDate() - 6);
      weekStart.setHours(0, 0, 0, 0);
      
      weeks.push({
        weekStart: weekStart.toISOString().split("T")[0],
        weekEnd: weekEnd.toISOString().split("T")[0],
      });
    }
    
    return weeks;
  }
}

export const paperV2Engine = new PaperV2TradingEngine();
