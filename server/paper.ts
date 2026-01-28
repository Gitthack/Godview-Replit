import { config } from "./config";
import { getMarkPrice } from "./binance";
import type { 
  Position, 
  Trade, 
  PaperAccountState, 
  PaperSettings, 
  SignalColor 
} from "@shared/schema";

interface SignalTriggerState {
  lastTriggeredAt: number;
  lastCandleTime: number;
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

  constructor() {
    this.settings = { ...config.paper };
    this.equity = this.settings.initialEquityUSDT;
    this.cash = this.settings.initialEquityUSDT;
  }

  getState(): PaperAccountState {
    let unrealizedPnl = 0;
    for (const pos of this.positions.values()) {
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
      trades: this.trades.slice(-100),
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
    candleTime: number
  ): Promise<void> {
    if (this.isPaused) return;

    const existingPosition = this.positions.get(symbol);

    if (signalColor === "RED" && existingPosition) {
      await this.closePosition(symbol, currentPrice, "Overheat signal - forced exit");
      return;
    }

    if (existingPosition) {
      const slPrice = existingPosition.stopLossPrice;
      const tpPrice = existingPosition.takeProfitPrice;

      if (currentPrice <= slPrice) {
        await this.closePosition(symbol, slPrice, "Stop loss hit");
      } else if (currentPrice >= tpPrice) {
        await this.closePosition(symbol, tpPrice, "Take profit hit");
      }
      return;
    }

    const shouldTrigger =
      (this.settings.tradeOnSignal === "CONFIRM" && signalColor === "YELLOW") ||
      (this.settings.tradeOnSignal === "READY" && (signalColor === "GREEN" || signalColor === "YELLOW"));

    if (!shouldTrigger) return;

    if (!this.canTriggerSignal(symbol, candleTime)) return;

    if (this.positions.size >= this.settings.maxOpenPositions) return;

    await this.openPosition(symbol, currentPrice, avgAmplitude, signalColor);
    this.recordSignalTrigger(symbol, candleTime);
  }

  private async openPosition(
    symbol: string,
    entryPrice: number,
    avgAmplitude: number,
    signalColor: SignalColor
  ): Promise<void> {
    const equity = this.cash;
    const riskAmount = equity * this.settings.riskPerTrade;
    
    const stopDistancePct = Math.max(avgAmplitude * 2, this.settings.minStopLossPct);
    const stopLossPct = stopDistancePct;
    const takeProfitPct = stopLossPct * this.settings.takeProfitRR;

    let positionNotional = riskAmount / stopDistancePct;
    
    const maxNotional = (equity * this.settings.leverage) / this.settings.maxOpenPositions;
    positionNotional = Math.min(positionNotional, maxNotional);

    const marginRequired = positionNotional / this.settings.leverage;
    
    if (marginRequired > this.cash) {
      positionNotional = this.cash * this.settings.leverage * 0.95;
    }

    const qty = positionNotional / entryPrice;
    const actualNotional = qty * entryPrice;
    const fee = actualNotional * this.settings.feeRate;
    const actualMargin = actualNotional / this.settings.leverage;

    if (actualMargin + fee > this.cash) return;

    this.cash -= actualMargin + fee;

    const position: Position = {
      id: `pos-${++this.tradeCounter}`,
      symbol,
      side: "LONG",
      entryPrice,
      markPrice: entryPrice,
      qty,
      notional: actualNotional,
      leverage: this.settings.leverage,
      unrealizedPnl: 0,
      unrealizedPnlPercent: 0,
      stopLossPrice: entryPrice * (1 - stopLossPct),
      takeProfitPrice: entryPrice * (1 + takeProfitPct),
      openedAt: Date.now(),
      signalReason: signalColor === "YELLOW" ? "Confirm signal" : "Ready signal",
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
      reason: position.signalReason,
    };

    this.trades.push(trade);
  }

  private async closePosition(symbol: string, exitPrice: number, reason: string): Promise<void> {
    const position = this.positions.get(symbol);
    if (!position) return;

    const pnl = (exitPrice - position.entryPrice) * position.qty;
    const fee = position.qty * exitPrice * this.settings.feeRate;
    const netPnl = pnl - fee;

    const margin = position.notional / this.settings.leverage;
    this.cash += margin + netPnl;
    this.realizedPnl += netPnl;

    this.totalClosedTrades++;
    if (netPnl > 0) this.winningTrades++;

    const trade: Trade = {
      id: `trade-${++this.tradeCounter}`,
      timestamp: Date.now(),
      symbol,
      action: "CLOSE",
      price: exitPrice,
      qty: position.qty,
      notional: position.qty * exitPrice,
      fee,
      pnl: netPnl,
      reason,
    };

    this.trades.push(trade);
    this.positions.delete(symbol);
  }

  async updateMarkPrices(prices: Map<string, string>): Promise<void> {
    for (const [symbol, position] of this.positions.entries()) {
      const markPriceStr = prices.get(symbol);
      if (!markPriceStr) continue;

      const markPrice = parseFloat(markPriceStr);
      position.markPrice = markPrice;
      position.unrealizedPnl = (markPrice - position.entryPrice) * position.qty;
      position.unrealizedPnlPercent = ((markPrice - position.entryPrice) / position.entryPrice) * 100;

      if (!this.isPaused) {
        if (markPrice <= position.stopLossPrice) {
          await this.closePosition(symbol, position.stopLossPrice, "Stop loss triggered");
        } else if (markPrice >= position.takeProfitPrice) {
          await this.closePosition(symbol, position.takeProfitPrice, "Take profit triggered");
        }
      }
    }
  }

  getPositionSymbols(): string[] {
    return Array.from(this.positions.keys());
  }
}

export const paperEngine = new PaperTradingEngine();
