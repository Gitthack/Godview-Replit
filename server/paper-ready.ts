import { config } from "./config";
import { db } from "./db";
import { eq } from "drizzle-orm";
import { getExecutionPrice } from "./binance";
import { 
  paperReadyTrades, 
  paperReadyPositions, 
  paperReadyAccountState,
  type InsertPaperReadyTrade,
  type InsertPaperReadyPosition,
  type PaperReadyPosition,
  type PaperReadyTrade,
  type PaperReadyState,
  type SignalColor,
  type Kline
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

interface PaperReadySettings {
  initialCapital: number;
  capitalPerTrade: number;
  leverage: number;
  maxPositions: number;
  slPct: number;
  tpPct: number;
}

class PaperReadyEngine {
  private static readonly FEE_RATE = 0.0004;
  private static readonly DEFAULT_SETTINGS: PaperReadySettings = {
    initialCapital: 1000,
    capitalPerTrade: 500,
    leverage: 20,
    maxPositions: 1,
    slPct: 0.025,
    tpPct: 0.06,
  };

  private settings: PaperReadySettings;
  private cash: number;
  private realizedPnl: number = 0;
  private positions: Map<string, PaperReadyPosition> = new Map();
  private trades: PaperReadyTrade[] = [];
  private winningTrades: number = 0;
  private totalClosedTrades: number = 0;
  private isPaused: boolean = false;
  private signalTriggers: Map<string, SignalTriggerState> = new Map();
  private tradeCounter: number = 0;
  private klineCache: Map<string, Kline[]> = new Map();
  private initialized: boolean = false;
  private saveDebounce: NodeJS.Timeout | null = null;
  private totalFees: number = 0;

  constructor() {
    this.settings = { ...PaperReadyEngine.DEFAULT_SETTINGS };
    this.cash = this.settings.initialCapital;
  }

  async initialize(): Promise<void> {
    if (this.initialized) return;
    
    try {
      const accountStates = await db.select().from(paperReadyAccountState).limit(1);
      
      if (accountStates.length > 0) {
        const state = accountStates[0];
        this.cash = state.cash;
        this.realizedPnl = state.realizedPnl;
        this.winningTrades = state.winningTrades;
        this.totalClosedTrades = state.totalClosedTrades;
        this.isPaused = state.isPaused;
        this.tradeCounter = state.tradeCounter;
        console.log(`[PAPER_READY] Loaded account state: cash=$${this.cash.toFixed(2)}, realizedPnl=$${this.realizedPnl.toFixed(2)}`);
      } else {
        await this.saveAccountState();
        console.log("[PAPER_READY] Created new account state in database");
      }

      const dbPositions = await db.select().from(paperReadyPositions);
      for (const dbPos of dbPositions) {
        const position: PaperReadyPosition = {
          id: dbPos.visibleId,
          symbol: dbPos.symbol,
          side: "LONG",
          entryPrice: dbPos.entryPrice,
          markPrice: dbPos.markPrice,
          qty: dbPos.qty,
          notional: dbPos.notional,
          leverage: dbPos.leverage,
          marginUsed: dbPos.notional / dbPos.leverage,
          unrealizedPnl: dbPos.unrealizedPnl,
          unrealizedPnlPercent: dbPos.unrealizedPnlPercent,
          stopLossPrice: dbPos.stopLossPrice,
          takeProfitPrice: dbPos.takeProfitPrice,
          openedAt: dbPos.openedAt,
          signalReason: dbPos.signalReason,
        };
        this.positions.set(dbPos.symbol, position);
      }
      console.log(`[PAPER_READY] Loaded ${this.positions.size} positions from database`);

      const dbTrades = await db.select().from(paperReadyTrades).orderBy(paperReadyTrades.timestamp);
      for (const dbTrade of dbTrades) {
        const trade: PaperReadyTrade = {
          id: dbTrade.visibleId,
          timestamp: dbTrade.timestamp,
          symbol: dbTrade.symbol,
          action: dbTrade.action as PaperReadyTrade["action"],
          price: dbTrade.price,
          qty: dbTrade.qty,
          notional: dbTrade.notional,
          fee: dbTrade.fee,
          pnl: dbTrade.pnl,
          reason: dbTrade.reason,
        };
        this.trades.push(trade);
        this.totalFees += dbTrade.fee;
      }
      
      if (this.trades.length > 0 && this.tradeCounter < this.trades.length) {
        this.tradeCounter = this.trades.length;
      }
      console.log(`[PAPER_READY] Loaded ${this.trades.length} trades from database, counter=${this.tradeCounter}`);

      this.initialized = true;
    } catch (error) {
      console.error("[PAPER_READY] Failed to initialize from database:", error);
      this.initialized = true;
    }
  }

  private async saveAccountState(): Promise<void> {
    try {
      const existing = await db.select().from(paperReadyAccountState).limit(1);
      const stateData = {
        cash: this.cash,
        realizedPnl: this.realizedPnl,
        winningTrades: this.winningTrades,
        totalClosedTrades: this.totalClosedTrades,
        isPaused: this.isPaused,
        tradeCounter: this.tradeCounter,
      };

      if (existing.length > 0) {
        await db.update(paperReadyAccountState)
          .set(stateData)
          .where(eq(paperReadyAccountState.id, existing[0].id));
      } else {
        await db.insert(paperReadyAccountState).values(stateData);
      }
    } catch (error) {
      console.error("[PAPER_READY] Failed to save account state:", error);
    }
  }

  private scheduleSave(): void {
    if (this.saveDebounce) clearTimeout(this.saveDebounce);
    this.saveDebounce = setTimeout(() => this.saveAccountState(), 3000);
  }

  private async saveTrade(trade: PaperReadyTrade): Promise<void> {
    try {
      const insertData: InsertPaperReadyTrade = {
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
      await db.insert(paperReadyTrades).values(insertData);
    } catch (error) {
      console.error("[PAPER_READY] Failed to save trade:", error);
    }
  }

  private async savePosition(position: PaperReadyPosition): Promise<void> {
    try {
      const insertData: InsertPaperReadyPosition = {
        visibleId: position.id,
        symbol: position.symbol,
        side: position.side,
        entryPrice: position.entryPrice,
        markPrice: position.markPrice,
        qty: position.qty,
        notional: position.notional,
        leverage: position.leverage,
        unrealizedPnl: position.unrealizedPnl,
        unrealizedPnlPercent: position.unrealizedPnlPercent,
        stopLossPrice: position.stopLossPrice,
        takeProfitPrice: position.takeProfitPrice,
        openedAt: position.openedAt,
        signalReason: position.signalReason,
      };
      
      const existing = await db.select().from(paperReadyPositions).where(eq(paperReadyPositions.symbol, position.symbol)).limit(1);
      if (existing.length > 0) {
        await db.update(paperReadyPositions).set(insertData).where(eq(paperReadyPositions.id, existing[0].id));
      } else {
        await db.insert(paperReadyPositions).values(insertData);
      }
    } catch (error) {
      console.error("[PAPER_READY] Failed to save position:", error);
    }
  }

  private async deletePosition(symbol: string): Promise<void> {
    try {
      await db.delete(paperReadyPositions).where(eq(paperReadyPositions.symbol, symbol));
    } catch (error) {
      console.error("[PAPER_READY] Failed to delete position:", error);
    }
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

  setKlineCache(symbol: string, klines: Kline[]): void {
    this.klineCache.set(symbol, klines);
  }

  async processSignal(
    symbol: string,
    signal: SignalColor,
    markPrice: number,
    candleTime: number
  ): Promise<void> {
    if (this.isPaused) return;
    if (signal !== "GREEN") return;

    if (!this.canTriggerSignal(symbol, candleTime)) {
      return;
    }

    if (this.positions.has(symbol)) {
      return;
    }

    if (this.cash < this.settings.capitalPerTrade) {
      console.log(`[PAPER_READY] SKIP ${symbol}: insufficient cash ($${this.cash.toFixed(2)} < $${this.settings.capitalPerTrade})`);
      return;
    }

    if (this.positions.size >= this.settings.maxPositions) {
      console.log(`[PAPER_READY] SKIP ${symbol}: max positions reached (${this.settings.maxPositions})`);
      return;
    }

    this.recordSignalTrigger(symbol, candleTime);
    await this.openPosition(symbol, markPrice);
  }

  private async openPosition(symbol: string, markPrice: number): Promise<void> {
    const marginUsed = this.settings.capitalPerTrade;
    const notional = marginUsed * this.settings.leverage;

    const { price: entryPrice, slippagePct } = await getExecutionPrice(symbol, "BUY", notional, markPrice);
    
    const qty = notional / entryPrice;
    const fee = notional * PaperReadyEngine.FEE_RATE;

    const stopLossPrice = entryPrice * (1 - this.settings.slPct);
    const takeProfitPrice = entryPrice * (1 + this.settings.tpPct);

    this.tradeCounter++;
    const positionId = `ready-pos-${this.tradeCounter}`;
    const tradeId = `ready-trade-${this.tradeCounter}`;

    const position: PaperReadyPosition = {
      id: positionId,
      symbol,
      side: "LONG",
      entryPrice,
      markPrice: entryPrice,
      qty,
      notional,
      leverage: this.settings.leverage,
      marginUsed,
      unrealizedPnl: 0,
      unrealizedPnlPercent: 0,
      stopLossPrice,
      takeProfitPrice,
      openedAt: Date.now(),
      signalReason: `Ready signal (GREEN) | Slippage: ${slippagePct.toFixed(3)}%`,
    };

    this.positions.set(symbol, position);
    this.cash -= marginUsed + fee;
    this.totalFees += fee;

    const trade: PaperReadyTrade = {
      id: tradeId,
      timestamp: Date.now(),
      symbol,
      action: "OPEN_AUTO_READY",
      price: entryPrice,
      qty,
      notional,
      fee,
      pnl: null,
      reason: `Ready signal | Margin: $${marginUsed} | Lev: ${this.settings.leverage}x | Slippage: ${slippagePct.toFixed(3)}%`,
    };

    this.trades.push(trade);
    await this.saveTrade(trade);
    await this.savePosition(position);
    this.scheduleSave();

    console.log(`[PAPER_READY] Opened ${symbol}: qty=${qty.toFixed(6)}, entry=${entryPrice.toFixed(6)}, slip=${slippagePct.toFixed(3)}%, margin=$${marginUsed}`);
  }

  async updateMarkPrices(markPrices: Map<string, number>): Promise<void> {
    const entries = Array.from(this.positions.entries());
    for (const [symbol, position] of entries) {
      const markPrice = markPrices.get(symbol);
      if (markPrice) {
        position.markPrice = markPrice;
        const priceDiff = markPrice - position.entryPrice;
        position.unrealizedPnl = priceDiff * position.qty;
        position.unrealizedPnlPercent = (priceDiff / position.entryPrice) * 100 * position.leverage;
      }
    }
  }

  async checkExits(markPrices: Map<string, number>, signalColors: Map<string, SignalColor>): Promise<void> {
    if (this.isPaused) return;

    const klines = this.klineCache;
    const entries = Array.from(this.positions.entries());

    for (const [symbol, position] of entries) {
      const markPrice = markPrices.get(symbol) || position.markPrice;
      const signal = signalColors.get(symbol);

      if (markPrice <= position.stopLossPrice) {
        await this.closePosition(symbol, markPrice, "CLOSE_SL", `Stop loss hit: mark=${markPrice.toFixed(6)} <= SL=${position.stopLossPrice.toFixed(6)}`);
        continue;
      }

      if (markPrice >= position.takeProfitPrice) {
        await this.closePosition(symbol, markPrice, "CLOSE_TP", `Take profit hit: mark=${markPrice.toFixed(6)} >= TP=${position.takeProfitPrice.toFixed(6)}`);
        continue;
      }

      if (signal === "RED") {
        await this.closePosition(symbol, markPrice, "CLOSE_RED", `Overheat signal - forced exit (RED)`);
        continue;
      }

      const symbolKlines = klines.get(symbol);
      if (symbolKlines && symbolKlines.length >= 10) {
        const closes = symbolKlines.map(k => k.close);
        const ema10 = calculateEMA(closes, 10);
        const lastClose = closes[closes.length - 1];
        
        if (lastClose < ema10) {
          await this.closePosition(symbol, markPrice, "CLOSE_RUNNER", `Runner exit: close=${lastClose.toFixed(6)} < EMA10=${ema10.toFixed(6)}`);
          continue;
        }
      }
    }
  }

  private async closePosition(
    symbol: string,
    markPrice: number,
    action: PaperReadyTrade["action"],
    reason: string
  ): Promise<void> {
    const position = this.positions.get(symbol);
    if (!position) return;

    const estimatedNotional = position.qty * markPrice;
    const { price: exitPrice, slippagePct } = await getExecutionPrice(symbol, "SELL", estimatedNotional, markPrice);

    const notional = position.qty * exitPrice;
    const fee = notional * PaperReadyEngine.FEE_RATE;
    const priceDiff = exitPrice - position.entryPrice;
    const pnl = priceDiff * position.qty - fee;

    this.cash += position.marginUsed + pnl;
    this.realizedPnl += pnl;
    this.totalFees += fee;
    this.totalClosedTrades++;
    if (pnl > 0) this.winningTrades++;

    this.tradeCounter++;
    const tradeId = `ready-trade-${this.tradeCounter}`;

    const trade: PaperReadyTrade = {
      id: tradeId,
      timestamp: Date.now(),
      symbol,
      action,
      price: exitPrice,
      qty: position.qty,
      notional,
      fee,
      pnl,
      reason: `${reason} | Slippage: ${slippagePct.toFixed(3)}%`,
    };

    this.trades.push(trade);
    this.positions.delete(symbol);

    await this.saveTrade(trade);
    await this.deletePosition(symbol);
    this.scheduleSave();

    console.log(`[PAPER_READY] Closed ${symbol}: ${action} pnl=$${pnl.toFixed(2)}, slip=${slippagePct.toFixed(3)}%`);
  }

  async reset(): Promise<void> {
    this.cash = this.settings.initialCapital;
    this.realizedPnl = 0;
    this.positions.clear();
    this.trades = [];
    this.winningTrades = 0;
    this.totalClosedTrades = 0;
    this.signalTriggers.clear();
    this.tradeCounter = 0;
    this.totalFees = 0;
    this.klineCache.clear();

    try {
      await db.delete(paperReadyTrades);
      await db.delete(paperReadyPositions);
      await this.saveAccountState();
      console.log("[PAPER_READY] Account reset");
    } catch (error) {
      console.error("[PAPER_READY] Failed to clear database on reset:", error);
    }
  }

  async updateSettings(newSettings: Partial<PaperReadySettings>): Promise<PaperReadySettings> {
    const oldCapital = this.settings.initialCapital;
    
    if (newSettings.initialCapital !== undefined) this.settings.initialCapital = newSettings.initialCapital;
    if (newSettings.capitalPerTrade !== undefined) this.settings.capitalPerTrade = newSettings.capitalPerTrade;
    if (newSettings.leverage !== undefined) this.settings.leverage = newSettings.leverage;
    if (newSettings.maxPositions !== undefined) this.settings.maxPositions = newSettings.maxPositions;
    // Convert percentage inputs (2.5, 6) to fractions (0.025, 0.06)
    if (newSettings.slPct !== undefined) this.settings.slPct = newSettings.slPct / 100;
    if (newSettings.tpPct !== undefined) this.settings.tpPct = newSettings.tpPct / 100;

    // If capital changed, reset the account
    if (newSettings.initialCapital !== undefined && newSettings.initialCapital !== oldCapital) {
      await this.reset();
    }

    console.log(`[PAPER_READY] Settings updated:`, this.settings);
    return this.settings;
  }

  async togglePause(): Promise<boolean> {
    this.isPaused = !this.isPaused;
    this.scheduleSave();
    return this.isPaused;
  }

  async closeAll(): Promise<{ closed: number }> {
    let closed = 0;
    const symbols = Array.from(this.positions.keys());
    
    for (const symbol of symbols) {
      const position = this.positions.get(symbol);
      if (position) {
        await this.closePosition(symbol, position.markPrice, "CLOSE_SL", "Manual close all");
        closed++;
      }
    }
    
    return { closed };
  }

  getState(): PaperReadyState {
    const positions = Array.from(this.positions.values());
    const unrealizedPnl = positions.reduce((sum, p) => sum + p.unrealizedPnl, 0);
    const equity = this.cash + unrealizedPnl + positions.reduce((sum, p) => sum + p.marginUsed, 0);

    return {
      equity,
      cash: this.cash,
      unrealizedPnl,
      realizedPnl: this.realizedPnl,
      totalFees: this.totalFees,
      positions,
      trades: [...this.trades].reverse().slice(0, 100),
      isPaused: this.isPaused,
      winRate: this.totalClosedTrades > 0 ? this.winningTrades / this.totalClosedTrades : 0,
      totalTrades: this.totalClosedTrades,
      winningTrades: this.winningTrades,
      params: {
        initialCapital: this.settings.initialCapital,
        capitalPerTrade: this.settings.capitalPerTrade,
        leverage: this.settings.leverage,
        maxPositions: this.settings.maxPositions,
        slPct: this.settings.slPct * 100,
        tpPct: this.settings.tpPct * 100,
      },
    };
  }
}

export const paperReadyEngine = new PaperReadyEngine();
