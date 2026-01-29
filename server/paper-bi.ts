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

class PaperBiEngine {
  private static readonly INITIAL_CAPITAL = 1000;
  private static readonly MARGIN_PER_TRADE = 500;
  private static readonly LEVERAGE = 15;
  private static readonly MAX_POSITIONS = 1;
  private static readonly STOP_LOSS_PCT = 0.03;
  private static readonly FEE_RATE = 0.0004;
  private static readonly COOLDOWN_MS = 60000;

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
  private tradeCounter: number = 0;
  private klineCache: Map<string, Kline[]> = new Map();
  private regimeCache: Map<string, BiRegimeInfo> = new Map();
  private initialized: boolean = false;
  private saveDebounce: NodeJS.Timeout | null = null;

  constructor() {
    this.cash = PaperBiEngine.INITIAL_CAPITAL;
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
  } | null {
    if (klines.length < 30) return null;
    
    const closes = klines.map(k => k.close);
    const highs = klines.map(k => k.high);
    const lows = klines.map(k => k.low);
    const volumes = klines.map(k => k.volume);
    
    const close = closes[closes.length - 1];
    const high = highs[highs.length - 1];
    const low = lows[lows.length - 1];
    const ema10 = calculateEMA(closes, 10);
    const ema20 = calculateEMA(closes, 20);
    const rsi = calculateRSI(closes);
    const priceDistance20 = (close - ema20) / ema20;
    
    const volNow = volumes[volumes.length - 1];
    const volAvg20 = volumes.slice(-20).reduce((a, b) => a + b, 0) / 20;
    const volRatio = volNow / volAvg20;

    const lookback = Math.min(96, klines.length);
    const peakHigh = Math.max(...highs.slice(-lookback));
    const demandLow = Math.min(...lows.slice(-lookback));

    return { ema10, ema20, rsi, priceDistance20, volRatio, peakHigh, demandLow, close, high, low };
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

    if (this.positions.has(symbol)) return;
    if (this.positions.size >= PaperBiEngine.MAX_POSITIONS) return;
    if (this.cash < PaperBiEngine.MARGIN_PER_TRADE) {
      console.log(`[PAPER_BI] SKIP_INSUFFICIENT_CASH: ${symbol} cash=$${this.cash.toFixed(2)}`);
      return;
    }
    if (!this.canTrigger(symbol, klines)) return;

    const ind = this.calculateIndicators(klines);
    if (!ind) return;

    const { ema10, ema20, rsi, priceDistance20, volRatio, peakHigh, demandLow, close, high, low } = ind;

    let entrySignal: { side: BiSide; mode: BiEntryMode; reason: string } | null = null;

    if (regime.regime !== "PARABOLIC_UP" && regime.regime !== "PARABOLIC_DOWN") {
      if (rsi <= 72 && priceDistance20 <= 0.08 && high < peakHigh * (1 - 0.006)) {
        if (close > ema10 && ema10 > ema20 && volRatio > 1.2) {
          entrySignal = {
            side: "LONG",
            mode: "PRE_PUMP_CONFIRM",
            reason: `LONG PRE_PUMP: Close>${ema10.toFixed(2)}>EMA20, RSI=${rsi.toFixed(1)}, Vol=${volRatio.toFixed(2)}x`
          };
        }
      }

      if (!entrySignal && rsi >= 28 && priceDistance20 >= -0.08 && low > demandLow * (1 + 0.006)) {
        if (high >= peakHigh * (1 - 0.006) && close < ema10 && close < ema20 && (rsi >= 60 || priceDistance20 > 0.06) && volRatio > 1.2) {
          entrySignal = {
            side: "SHORT",
            mode: "PEAK_FAIL",
            reason: `SHORT PEAK_FAIL: Touched peak, Close<EMA10<EMA20, RSI=${rsi.toFixed(1)}, Vol=${volRatio.toFixed(2)}x`
          };
        }
      }

      if (!entrySignal && regime.regime === "TREND_DOWN" && close < ema20 && rsi >= 45 && rsi <= 65) {
        entrySignal = {
          side: "SHORT",
          mode: "EMA20_BREAKDOWN_RETEST",
          reason: `SHORT EMA20_BREAKDOWN: Close<EMA20, RSI=${rsi.toFixed(1)}, Regime=TREND_DOWN`
        };
      }
    }

    if (entrySignal) {
      if (entrySignal.side === "LONG" && (regime.regime === "PARABOLIC_UP" || regime.regime === "TREND_DOWN")) {
        return;
      }
      if (entrySignal.side === "SHORT" && (regime.regime === "PARABOLIC_DOWN" || regime.regime === "TREND_UP")) {
        return;
      }

      await this.openPosition(symbol, entrySignal.side, entrySignal.mode, markPrice, entrySignal.reason, ind);
      this.markTriggered(symbol, klines[klines.length - 1].openTime);
    }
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

    const margin = PaperBiEngine.MARGIN_PER_TRADE;
    const notional = margin * PaperBiEngine.LEVERAGE;

    const orderSide = side === "LONG" ? "BUY" : "SELL";
    const { price: entryPrice, slippagePct } = await getExecutionPrice(symbol, orderSide, notional, markPrice);

    const qty = notional / entryPrice;
    const fee = notional * PaperBiEngine.FEE_RATE;

    this.cash -= margin + fee;
    this.totalFees += fee;
    this.tradeCounter++;

    const slPrice = side === "LONG"
      ? entryPrice * (1 - PaperBiEngine.STOP_LOSS_PCT)
      : entryPrice * (1 + PaperBiEngine.STOP_LOSS_PCT);

    const position: PaperBiPosition = {
      id: `bi-pos-${this.tradeCounter}`,
      symbol,
      side,
      entryPrice,
      markPrice: entryPrice,
      qty,
      qtyRemaining: qty,
      notional,
      leverage: PaperBiEngine.LEVERAGE,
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
        if (price >= position.stopLossPrice) {
          await this.closePosition(symbol, position.qtyRemaining, price, "CLOSE_SL", `Stop loss hit @ $${price.toFixed(4)}`);
          continue;
        }

        const demandZone = demandLow * (1 + 0.006);
        if (!position.exitPlan.tp1Done && close <= demandZone) {
          const buyQty = position.qtyRemaining * 0.5;
          await this.closePosition(symbol, buyQty, price, "CLOSE_TP1", `TP1 50% @ demand zone $${demandZone.toFixed(4)}`);
          position.exitPlan.tp1Done = true;
          position.exitPlan.lastActionCandleTime = currentCandle;
          continue;
        }

        if (position.exitPlan.tp1Done && !position.exitPlan.tp2Done && close <= demandZone) {
          const buyQty = position.qtyRemaining * 0.6;
          await this.closePosition(symbol, buyQty, price, "CLOSE_TP2", `TP2 30% @ second demand touch`);
          position.exitPlan.tp2Done = true;
          position.exitPlan.runnerMode = true;
          position.exitPlan.lastActionCandleTime = currentCandle;
          continue;
        }

        if (position.exitPlan.runnerMode) {
          if (close > ema20) {
            await this.closePosition(symbol, position.qtyRemaining, price, "CLOSE_RUNNER", `Runner exit: Close>EMA20`);
            continue;
          }
          if (close > ema10) {
            position.exitPlan.stallCount++;
            if (position.exitPlan.stallCount >= 2) {
              await this.closePosition(symbol, position.qtyRemaining, price, "CLOSE_RUNNER", `Runner exit: Close>EMA10 confirmed`);
              continue;
            }
          } else {
            position.exitPlan.stallCount = 0;
          }
        }

        if (!position.exitPlan.stallDone && position.unrealizedPnl > 0) {
          if (close > ema20) {
            position.exitPlan.stallCount++;
            if (position.exitPlan.stallCount >= 4) {
              const buyQty = position.qtyRemaining * 0.5;
              await this.closePosition(symbol, buyQty, price, "CLOSE_STALL", `Stall exit 50%: 4 bars above EMA20 with profit`);
              position.exitPlan.stallDone = true;
              position.exitPlan.lastActionCandleTime = currentCandle;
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
    this.cash = PaperBiEngine.INITIAL_CAPITAL;
    this.realizedPnl = 0;
    this.totalFees = 0;
    this.positions.clear();
    this.trades = [];
    this.winningTrades = 0;
    this.totalClosedTrades = 0;
    this.isPaused = false;
    this.signalTriggers.clear();
    this.watches.clear();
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
        initialCapital: PaperBiEngine.INITIAL_CAPITAL,
        marginPerTrade: PaperBiEngine.MARGIN_PER_TRADE,
        leverage: PaperBiEngine.LEVERAGE,
        maxPositions: PaperBiEngine.MAX_POSITIONS,
        stopLossPct: PaperBiEngine.STOP_LOSS_PCT,
      },
    };
  }
}

export const paperBiEngine = new PaperBiEngine();
