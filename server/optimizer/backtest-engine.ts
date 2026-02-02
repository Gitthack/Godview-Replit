import { config } from "../config";
import { calculateEMA, calculateRSI, calculateSignal } from "../indicators";
import { classifyRegime, checkEntryFilter } from "../strategy";
import type { RawKline } from "../binance";
import type { LongParams, ShortParams, BacktestMetrics, AccountConfig, BacktestTradeRecord } from "@shared/schema";

export type { RawKline };

interface BacktestPosition {
  symbol: string;
  side: "LONG" | "SHORT";
  entryPrice: number;
  qty: number;
  qtyRemaining: number;
  entryTime: number;
  stopLoss: number;
  stopDistance: number;
  peakHigh: number;
  tp1Done: boolean;
  tp2Done: boolean;
  stallCount: number;
  barsHeld: number;
  marginUsed: number;
  notional: number;
  reasonEntry: string;
}

interface BacktestTrade {
  timestamp: number;
  symbol: string;
  action: string;
  price: number;
  qty: number;
  notional: number;
  fee: number;
  pnl: number;
}

interface BacktestState {
  equity: number;
  cash: number;
  marginUsed: number;
  positions: Map<string, BacktestPosition>;
  trades: BacktestTrade[];
  tradeRecords: BacktestTradeRecord[];
  peakEquity: number;
  maxDrawdown: number;
  skippedTrades: number;
  config: AccountConfig;
}

const FEE_RATE = config.paper.feeRate;

const DEFAULT_ACCOUNT_CONFIG: AccountConfig = {
  initialEquityUSDT: 1000,
  leverage: 3,
  positionSizingMode: "RISK_PCT",
  riskPerTrade: 1.0,
  marginPerTradeUSDT: 100,
  maxMarginUsePct: 0.9,
  maxOpenPositions: 1,
};

export function runLongBacktest(
  symbolKlines: Map<string, RawKline[]>,
  params: LongParams,
  startTime: number,
  endTime: number,
  accountConfig?: AccountConfig
): BacktestMetrics {
  const cfg = { ...DEFAULT_ACCOUNT_CONFIG, ...accountConfig };
  const state: BacktestState = {
    equity: cfg.initialEquityUSDT,
    cash: cfg.initialEquityUSDT,
    marginUsed: 0,
    positions: new Map(),
    trades: [],
    tradeRecords: [],
    peakEquity: cfg.initialEquityUSDT,
    maxDrawdown: 0,
    skippedTrades: 0,
    config: cfg,
  };

  const allKlines: { symbol: string; kline: RawKline; index: number }[] = [];
  
  const entries = Array.from(symbolKlines.entries());
  for (const [symbol, klines] of entries) {
    for (let i = 0; i < klines.length; i++) {
      const k = klines[i];
      if (k.closeTime >= startTime && k.closeTime <= endTime) {
        allKlines.push({ symbol, kline: k, index: i });
      }
    }
  }

  allKlines.sort((a, b) => a.kline.closeTime - b.kline.closeTime);

  for (const { symbol, kline, index } of allKlines) {
    const fullKlines = symbolKlines.get(symbol)!;
    const historicalKlines = fullKlines.slice(0, index + 1);
    
    if (historicalKlines.length < 60) continue;

    processLongBar(state, symbol, historicalKlines, kline, params, symbolKlines);
  }

  const posEntries = Array.from(state.positions.entries());
  for (const [symbol, pos] of posEntries) {
    const klines = symbolKlines.get(symbol);
    if (klines && klines.length > 0) {
      const lastPrice = klines[klines.length - 1].close;
      closePosition(state, pos, lastPrice, "END_BACKTEST");
    }
  }

  return computeMetrics(state);
}

function processLongBar(
  state: BacktestState,
  symbol: string,
  klines: RawKline[],
  currentBar: RawKline,
  params: LongParams,
  symbolKlines: Map<string, RawKline[]>
): void {
  const existingPos = state.positions.get(symbol);
  
  if (existingPos) {
    existingPos.barsHeld++;
    
    if (currentBar.low <= existingPos.stopLoss) {
      closePosition(state, existingPos, existingPos.stopLoss, "STOP_LOSS", currentBar.closeTime);
      state.positions.delete(symbol);
      return;
    }

    if (currentBar.high > existingPos.peakHigh) {
      existingPos.peakHigh = currentBar.high;
    }

    const closes = klines.map(k => k.close);
    const ema10 = calculateLastEMA(closes, 10);
    const ema20 = calculateLastEMA(closes, 20);

    const peakZonePrice = existingPos.peakHigh * (1 - params.peakZoneBuffer);
    
    if (!existingPos.tp1Done && currentBar.high >= peakZonePrice) {
      const sellQty = existingPos.qtyRemaining * params.stallExitPct;
      if (sellQty > 0.0001) {
        const pnl = (peakZonePrice - existingPos.entryPrice) * sellQty;
        const fee = peakZonePrice * sellQty * FEE_RATE;
        const marginReleased = existingPos.marginUsed * (sellQty / existingPos.qty);
        state.cash += marginReleased + pnl - fee;
        state.marginUsed -= marginReleased;
        state.trades.push({
          timestamp: currentBar.closeTime,
          symbol,
          action: "TP1",
          price: peakZonePrice,
          qty: sellQty,
          notional: peakZonePrice * sellQty,
          fee,
          pnl,
        });
        existingPos.qtyRemaining -= sellQty;
        existingPos.tp1Done = true;
      }
    }

    if (existingPos.qtyRemaining > 0.0001) {
      if (currentBar.close < ema20) {
        existingPos.stallCount++;
        if (existingPos.stallCount >= params.stallBars) {
          const unrealizedPnl = (currentBar.close - existingPos.entryPrice) * existingPos.qtyRemaining;
          if (unrealizedPnl > 0) {
            closePosition(state, existingPos, currentBar.close, "STALL_EXIT", currentBar.closeTime);
            state.positions.delete(symbol);
            return;
          }
        }
      } else {
        existingPos.stallCount = 0;
      }

      if (existingPos.tp1Done && currentBar.close < ema10) {
        closePosition(state, existingPos, currentBar.close, "RUNNER_EXIT", currentBar.closeTime);
        state.positions.delete(symbol);
        return;
      }
    } else {
      state.positions.delete(symbol);
    }
  } else {
    const cfg = state.config;
    if (state.positions.size >= cfg.maxOpenPositions) return;

    const signal = calculateSignal(klines);
    if (signal.color !== "GREEN" && signal.color !== "YELLOW") return;

    const regimeResult = classifyRegime(klines);
    if (regimeResult.regime === "PARABOLIC") return;

    const closes = klines.map(k => k.close);
    const rsiValues = calculateRSI(closes, 14);
    const ema20Values = calculateEMA(closes, 20);
    
    if (rsiValues.length === 0 || ema20Values.length === 0) return;
    
    const rsi = rsiValues[rsiValues.length - 1];
    const ema20 = ema20Values[ema20Values.length - 1];
    const priceDistance = (currentBar.close - ema20) / ema20;

    if (rsi > params.entryMaxRSI) return;
    if (priceDistance > params.entryMaxDist20) return;

    const peakHigh = findPeakHigh(klines, 96);
    const entryFilter = checkEntryFilter(klines, peakHigh, rsi, priceDistance);
    if (!entryFilter.allowed) return;

    const avgAmplitude = calculateAvgAmplitude(klines.slice(-20));
    const stopLoss = Math.max(
      currentBar.close * (1 - 0.02),
      currentBar.close - (2 * avgAmplitude * currentBar.close)
    );
    const stopDistance = (currentBar.close - stopLoss) / currentBar.close;

    let notional: number;
    let marginUsed: number;
    let qty: number;

    if (cfg.positionSizingMode === "RISK_PCT") {
      const riskAmount = state.equity * (cfg.riskPerTrade / 100);
      qty = riskAmount / (stopDistance * currentBar.close);
      notional = qty * currentBar.close;
      marginUsed = notional / cfg.leverage;
    } else {
      marginUsed = cfg.marginPerTradeUSDT;
      notional = marginUsed * cfg.leverage;
      qty = notional / currentBar.close;
    }

    const maxAllowedMargin = state.equity * cfg.maxMarginUsePct;
    if (state.marginUsed + marginUsed > maxAllowedMargin) {
      state.skippedTrades++;
      return;
    }
    if (state.cash < marginUsed) {
      state.skippedTrades++;
      return;
    }

    const fee = notional * FEE_RATE;
    state.cash -= marginUsed + fee;
    state.marginUsed += marginUsed;
    
    const position: BacktestPosition = {
      symbol,
      side: "LONG",
      entryPrice: currentBar.close,
      qty,
      qtyRemaining: qty,
      entryTime: currentBar.closeTime,
      stopLoss,
      stopDistance,
      peakHigh: currentBar.close,
      tp1Done: false,
      tp2Done: false,
      stallCount: 0,
      barsHeld: 0,
      marginUsed,
      notional,
      reasonEntry: `Signal:${signal.color}_Regime:${regimeResult.regime}`,
    };
    
    state.positions.set(symbol, position);
    state.trades.push({
      timestamp: currentBar.closeTime,
      symbol,
      action: "OPEN_LONG",
      price: currentBar.close,
      qty,
      notional,
      fee,
      pnl: 0,
    });
  }

  updateEquity(state, symbolKlines);
}

export function runShortBacktest(
  symbolKlines: Map<string, RawKline[]>,
  params: ShortParams,
  startTime: number,
  endTime: number,
  accountConfig?: AccountConfig
): BacktestMetrics {
  const cfg = { ...DEFAULT_ACCOUNT_CONFIG, leverage: 2, ...accountConfig };
  const state: BacktestState = {
    equity: cfg.initialEquityUSDT,
    cash: cfg.initialEquityUSDT,
    marginUsed: 0,
    positions: new Map(),
    trades: [],
    tradeRecords: [],
    peakEquity: cfg.initialEquityUSDT,
    maxDrawdown: 0,
    skippedTrades: 0,
    config: cfg,
  };

  const allKlines: { symbol: string; kline: RawKline; index: number }[] = [];
  
  const entries = Array.from(symbolKlines.entries());
  for (const [symbol, klines] of entries) {
    for (let i = 0; i < klines.length; i++) {
      const k = klines[i];
      if (k.closeTime >= startTime && k.closeTime <= endTime) {
        allKlines.push({ symbol, kline: k, index: i });
      }
    }
  }

  allKlines.sort((a, b) => a.kline.closeTime - b.kline.closeTime);

  for (const { symbol, kline, index } of allKlines) {
    const fullKlines = symbolKlines.get(symbol)!;
    const historicalKlines = fullKlines.slice(0, index + 1);
    
    if (historicalKlines.length < 60) continue;

    processShortBar(state, symbol, historicalKlines, kline, params, symbolKlines);
  }

  const posEntries = Array.from(state.positions.entries());
  for (const [symbol, pos] of posEntries) {
    const klines = symbolKlines.get(symbol);
    if (klines && klines.length > 0) {
      const lastPrice = klines[klines.length - 1].close;
      closeShortPosition(state, pos, lastPrice, "END_BACKTEST");
    }
  }

  return computeMetrics(state);
}

function processShortBar(
  state: BacktestState,
  symbol: string,
  klines: RawKline[],
  currentBar: RawKline,
  params: ShortParams,
  symbolKlines: Map<string, RawKline[]>
): void {
  const existingPos = state.positions.get(symbol);
  
  if (existingPos) {
    existingPos.barsHeld++;
    
    if (currentBar.high >= existingPos.stopLoss) {
      closeShortPosition(state, existingPos, existingPos.stopLoss, "STOP_LOSS", currentBar.closeTime);
      state.positions.delete(symbol);
      return;
    }

    if (existingPos.barsHeld >= params.timeStopBars) {
      closeShortPosition(state, existingPos, currentBar.close, "TIME_STOP", currentBar.closeTime);
      state.positions.delete(symbol);
      return;
    }

    const closes = klines.map(k => k.close);
    const ema20 = calculateLastEMA(closes, 20);

    if (params.hardExitAboveEma20 && currentBar.close > ema20) {
      closeShortPosition(state, existingPos, currentBar.close, "EMA20_EXIT", currentBar.closeTime);
      state.positions.delete(symbol);
      return;
    }

    const targetTP1 = existingPos.entryPrice * (1 - params.tp1Pct * 0.1);
    if (!existingPos.tp1Done && currentBar.low <= targetTP1) {
      const sellQty = existingPos.qtyRemaining * 0.5;
      if (sellQty > 0.0001) {
        const pnl = (existingPos.entryPrice - targetTP1) * sellQty;
        const fee = targetTP1 * sellQty * FEE_RATE;
        const marginReleased = existingPos.marginUsed * (sellQty / existingPos.qty);
        state.cash += marginReleased + pnl - fee;
        state.marginUsed -= marginReleased;
        state.trades.push({
          timestamp: currentBar.closeTime,
          symbol,
          action: "TP1_SHORT",
          price: targetTP1,
          qty: sellQty,
          notional: targetTP1 * sellQty,
          fee,
          pnl,
        });
        existingPos.qtyRemaining -= sellQty;
        existingPos.tp1Done = true;
      }
    }
  } else {
    const cfg = state.config;
    if (state.positions.size >= cfg.maxOpenPositions) return;

    const closes = klines.map(k => k.close);
    const rsiValues = calculateRSI(closes, 14);
    const ema20Values = calculateEMA(closes, 20);
    
    if (rsiValues.length === 0 || ema20Values.length === 0) return;
    
    const rsi = rsiValues[rsiValues.length - 1];
    const ema20 = ema20Values[ema20Values.length - 1];
    const priceDistance = (currentBar.close - ema20) / ema20;

    if (rsi > params.minRSIToShort) return;
    if (priceDistance > params.maxDownDist20Entry) return;

    const volumes = klines.map(k => k.volume);
    const volAvg = volumes.slice(-20).reduce((a, b) => a + b, 0) / 20;
    const volNow = volumes[volumes.length - 1];
    if (volNow < volAvg * params.breakdownVolMultiplier) return;

    const body = Math.abs(currentBar.close - currentBar.open);
    const lowerWick = Math.min(currentBar.close, currentBar.open) - currentBar.low;
    if (body > 0 && lowerWick / body > params.wickBodyRatio) return;

    const stopLoss = currentBar.close * 1.03;
    const stopDistance = (stopLoss - currentBar.close) / currentBar.close;

    let notional: number;
    let marginUsed: number;
    let qty: number;

    if (cfg.positionSizingMode === "RISK_PCT") {
      const riskAmount = state.equity * (cfg.riskPerTrade / 100);
      qty = riskAmount / (stopDistance * currentBar.close);
      notional = qty * currentBar.close;
      marginUsed = notional / cfg.leverage;
    } else {
      marginUsed = cfg.marginPerTradeUSDT;
      notional = marginUsed * cfg.leverage;
      qty = notional / currentBar.close;
    }

    const maxAllowedMargin = state.equity * cfg.maxMarginUsePct;
    if (state.marginUsed + marginUsed > maxAllowedMargin) {
      state.skippedTrades++;
      return;
    }
    if (state.cash < marginUsed) {
      state.skippedTrades++;
      return;
    }

    const fee = notional * FEE_RATE;
    state.cash -= marginUsed + fee;
    state.marginUsed += marginUsed;
    
    const position: BacktestPosition = {
      symbol,
      side: "SHORT",
      entryPrice: currentBar.close,
      qty,
      qtyRemaining: qty,
      entryTime: currentBar.closeTime,
      stopLoss,
      stopDistance,
      peakHigh: currentBar.close,
      tp1Done: false,
      tp2Done: false,
      stallCount: 0,
      barsHeld: 0,
      marginUsed,
      notional,
      reasonEntry: `RSI:${rsi.toFixed(0)}_Dist:${(priceDistance*100).toFixed(1)}%`,
    };
    
    state.positions.set(symbol, position);
    state.trades.push({
      timestamp: currentBar.closeTime,
      symbol,
      action: "OPEN_SHORT",
      price: currentBar.close,
      qty,
      notional,
      fee,
      pnl: 0,
    });
  }

  updateEquity(state, symbolKlines);
}

function closePosition(
  state: BacktestState,
  pos: BacktestPosition,
  price: number,
  reason: string,
  timestamp?: number
): void {
  const pnl = (price - pos.entryPrice) * pos.qtyRemaining;
  const fee = price * pos.qtyRemaining * FEE_RATE;
  const marginReleased = pos.marginUsed * (pos.qtyRemaining / pos.qty);
  
  state.cash += marginReleased + pnl - fee;
  state.marginUsed -= marginReleased;
  
  state.trades.push({
    timestamp: timestamp || Date.now(),
    symbol: pos.symbol,
    action: `CLOSE_${reason}`,
    price,
    qty: pos.qtyRemaining,
    notional: price * pos.qtyRemaining,
    fee,
    pnl,
  });

  state.tradeRecords.push({
    symbol: pos.symbol,
    side: "LONG",
    openedAt: pos.entryTime,
    closedAt: timestamp || Date.now(),
    entryPrice: pos.entryPrice,
    exitPrice: price,
    qty: pos.qtyRemaining,
    notional: pos.notional,
    marginUsed: pos.marginUsed,
    leverage: state.config.leverage,
    pnlRealized: pnl,
    fees: fee,
    reasonEntry: pos.reasonEntry,
    reasonExit: reason,
  });
}

function closeShortPosition(
  state: BacktestState,
  pos: BacktestPosition,
  price: number,
  reason: string,
  timestamp?: number
): void {
  const pnl = (pos.entryPrice - price) * pos.qtyRemaining;
  const fee = price * pos.qtyRemaining * FEE_RATE;
  const marginReleased = pos.marginUsed * (pos.qtyRemaining / pos.qty);
  
  state.cash += marginReleased + pnl - fee;
  state.marginUsed -= marginReleased;
  
  state.trades.push({
    timestamp: timestamp || Date.now(),
    symbol: pos.symbol,
    action: `CLOSE_SHORT_${reason}`,
    price,
    qty: pos.qtyRemaining,
    notional: price * pos.qtyRemaining,
    fee,
    pnl,
  });

  state.tradeRecords.push({
    symbol: pos.symbol,
    side: "SHORT",
    openedAt: pos.entryTime,
    closedAt: timestamp || Date.now(),
    entryPrice: pos.entryPrice,
    exitPrice: price,
    qty: pos.qtyRemaining,
    notional: pos.notional,
    marginUsed: pos.marginUsed,
    leverage: state.config.leverage,
    pnlRealized: pnl,
    fees: fee,
    reasonEntry: pos.reasonEntry,
    reasonExit: reason,
  });
}

function updateEquity(state: BacktestState, symbolKlines: Map<string, RawKline[]>): void {
  let unrealizedPnl = 0;
  
  const posEntries = Array.from(state.positions.entries());
  for (const [symbol, pos] of posEntries) {
    const klines = symbolKlines.get(symbol);
    if (klines && klines.length > 0) {
      const currentPrice = klines[klines.length - 1].close;
      if (pos.side === "LONG") {
        unrealizedPnl += (currentPrice - pos.entryPrice) * pos.qtyRemaining;
      } else {
        unrealizedPnl += (pos.entryPrice - currentPrice) * pos.qtyRemaining;
      }
    }
  }
  
  state.equity = state.cash + unrealizedPnl;
  
  if (state.equity > state.peakEquity) {
    state.peakEquity = state.equity;
  }
  
  const drawdown = (state.peakEquity - state.equity) / state.peakEquity;
  if (drawdown > state.maxDrawdown) {
    state.maxDrawdown = drawdown;
  }
}

function computeMetrics(state: BacktestState): BacktestMetrics {
  const closeTrades = state.trades.filter(t => t.action.startsWith("CLOSE") || t.action.startsWith("TP"));
  const winTrades = closeTrades.filter(t => t.pnl > 0);
  const lossTrades = closeTrades.filter(t => t.pnl <= 0);
  
  const totalGrossProfit = winTrades.reduce((sum, t) => sum + t.pnl, 0);
  const totalGrossLoss = Math.abs(lossTrades.reduce((sum, t) => sum + t.pnl, 0));
  const totalFees = state.trades.reduce((sum, t) => sum + t.fee, 0);
  
  const initialEquity = state.config.initialEquityUSDT;
  const returnPct = ((state.equity - initialEquity) / initialEquity) * 100;
  const maxDDPct = state.maxDrawdown * 100;
  const trades = closeTrades.length;
  const winRate = trades > 0 ? winTrades.length / trades : 0;
  const profitFactor = totalGrossLoss > 0 ? totalGrossProfit / totalGrossLoss : totalGrossProfit > 0 ? Infinity : 0;
  const feesRatio = totalGrossProfit > 0 ? totalFees / totalGrossProfit : 1;
  
  const score = calculateScore(returnPct, maxDDPct, trades, feesRatio);
  
  return {
    returnPct,
    maxDDPct,
    trades,
    winRate,
    profitFactor,
    feesRatio,
    score,
  };
}

function calculateScore(returnPct: number, maxDDPct: number, trades: number, feesRatio: number): number {
  return returnPct - 1.5 * maxDDPct + 0.2 * Math.log(trades + 1) - 0.8 * feesRatio;
}

function calculateLastEMA(closes: number[], period: number): number {
  if (closes.length < period) return closes[closes.length - 1] || 0;
  const k = 2 / (period + 1);
  let ema = closes.slice(0, period).reduce((a, b) => a + b, 0) / period;
  for (let i = period; i < closes.length; i++) {
    ema = closes[i] * k + ema * (1 - k);
  }
  return ema;
}

function findPeakHigh(klines: RawKline[], lookback: number): number {
  const relevantKlines = klines.slice(-lookback - 1, -1);
  if (relevantKlines.length === 0) return 0;
  return Math.max(...relevantKlines.map(k => k.high));
}

function calculateAvgAmplitude(klines: RawKline[]): number {
  if (klines.length === 0) return 0.02;
  let sum = 0;
  for (const k of klines) {
    sum += (k.high - k.low) / k.close;
  }
  return sum / klines.length;
}

export function generateLongParams(numCandidates: number): LongParams[] {
  const params: LongParams[] = [];
  
  for (let i = 0; i < numCandidates; i++) {
    params.push({
      entryMaxRSI: randomInRange(66, 72),
      entryMaxDist20: randomInRange(0.05, 0.09),
      volMultiplier: randomInRange(1.2, 1.8),
      rangeMax: randomInRange(0.08, 0.14),
      squeezeRatio: randomInRange(0.72, 0.90),
      peakZoneBuffer: randomInRange(0.0035, 0.009),
      emaRetestBand: randomInRange(0.0015, 0.006),
      stallBars: Math.floor(randomInRange(3, 8)),
      stallExitPct: randomInRange(0.35, 0.70),
      runnerConfirmBars: Math.floor(randomInRange(0, 2)),
    });
  }
  
  return params;
}

export function generateShortParams(numCandidates: number): ShortParams[] {
  const params: ShortParams[] = [];
  
  for (let i = 0; i < numCandidates; i++) {
    const tp1 = randomInRange(0.4, 0.6);
    const tp2 = randomInRange(0.2, 0.4);
    const runner = 1 - tp1 - tp2;
    
    params.push({
      minRSIToShort: randomInRange(40, 55),
      maxDownDist20Entry: randomInRange(-0.10, -0.05),
      cooldownMs: randomInRange(60000, 180000),
      timeStopBars: Math.floor(randomInRange(8, 18)),
      hardExitAboveEma20: Math.random() > 0.3,
      tp1Pct: tp1,
      tp2Pct: tp2,
      runnerPct: Math.max(0, runner),
      wickBodyRatio: randomInRange(1.6, 2.2),
      breakdownVolMultiplier: randomInRange(1.1, 1.6),
    });
  }
  
  return params;
}

function randomInRange(min: number, max: number): number {
  return min + Math.random() * (max - min);
}

export function scoreMetrics(m: BacktestMetrics): number {
  const logTrades = m.trades > 0 ? Math.log(m.trades + 1) : 0;
  return m.returnPct - 1.5 * m.maxDDPct + 0.2 * logTrades - 0.8 * m.feesRatio;
}
