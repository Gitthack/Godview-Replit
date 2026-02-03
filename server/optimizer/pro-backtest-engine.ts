import type { 
  RawKline 
} from "../binance";
import type {
  LongParams,
  ShortParams,
  CostModel,
  PriceMode,
  ProBacktestMetrics,
  ProCostBreakdown,
  BacktestMetrics,
} from "@shared/schema";
import {
  calculateDynamicSlippage,
  FundingRate,
  calculateFundingCost,
  approximateFundingCost,
} from "../binance";

interface ProBacktestConfig {
  priceMode: PriceMode;
  costModel: CostModel;
  side: "LONG" | "SHORT";
  initialEquity: number;
  leverage: number;
  riskPerTrade: number;
  maxPositions: number;
}

interface TradeRecord {
  entryTime: number;
  entryPrice: number;
  exitTime: number;
  exitPrice: number;
  qty: number;
  notional: number;
  pnl: number;
  feeCost: number;
  slippageCost: number;
  fundingCost: number;
  holdingBars: number;
  regime?: string;
}

interface ProBacktestResult {
  metrics: ProBacktestMetrics;
  trades: TradeRecord[];
  equityCurve: { t: number; equity: number }[];
  regimePerformance: Record<string, { trades: number; pnl: number; winRate: number }>;
}

function getExecutionPrice(
  klines: RawKline[],
  barIndex: number,
  priceMode: PriceMode,
  isEntry: boolean
): number {
  if (priceMode === "NEXT_OPEN") {
    const nextBar = klines[barIndex + 1];
    if (nextBar) {
      return nextBar.open;
    }
    return klines[barIndex].close;
  } else {
    const bar = klines[barIndex];
    return (bar.high + bar.low + bar.close) / 3;
  }
}

function applySlippage(
  price: number,
  slippagePct: number,
  side: "LONG" | "SHORT",
  isEntry: boolean
): number {
  const direction = (side === "LONG" && isEntry) || (side === "SHORT" && !isEntry) ? 1 : -1;
  return price * (1 + direction * slippagePct);
}

function calculateATR(klines: RawKline[], period: number = 14): number {
  if (klines.length < period + 1) return 0;
  
  let atrSum = 0;
  for (let i = klines.length - period; i < klines.length; i++) {
    const k = klines[i];
    const prevK = klines[i - 1];
    const tr = Math.max(
      k.high - k.low,
      Math.abs(k.high - prevK.close),
      Math.abs(k.low - prevK.close)
    );
    atrSum += tr;
  }
  return atrSum / period;
}

function classifyRegime(klines: RawKline[], index: number): string {
  if (index < 20) return "UNKNOWN";
  
  const lookback = klines.slice(Math.max(0, index - 20), index + 1);
  if (lookback.length < 10) return "UNKNOWN";
  
  const closes = lookback.map(k => k.close);
  const firstPrice = closes[0];
  const lastPrice = closes[closes.length - 1];
  const changePct = ((lastPrice - firstPrice) / firstPrice) * 100;
  
  let volatilitySum = 0;
  for (let i = 1; i < closes.length; i++) {
    volatilitySum += Math.abs((closes[i] - closes[i-1]) / closes[i-1]);
  }
  const avgVolatility = volatilitySum / (closes.length - 1);
  
  if (Math.abs(changePct) > 15) {
    return changePct > 0 ? "PARABOLIC_UP" : "PARABOLIC_DOWN";
  } else if (Math.abs(changePct) > 5) {
    return changePct > 0 ? "TREND_UP" : "TREND_DOWN";
  } else if (avgVolatility < 0.01) {
    return "RANGE";
  }
  
  return "MIXED";
}

function checkLongSignal(
  klines: RawKline[],
  index: number,
  params: LongParams
): { signal: boolean; reason: string } {
  if (index < 30) return { signal: false, reason: "INSUFFICIENT_DATA" };
  
  const lookback = klines.slice(Math.max(0, index - 30), index + 1);
  const closes = lookback.map(k => k.close);
  
  const ema5 = calculateEMA(closes, 5);
  const ema10 = calculateEMA(closes, 10);
  const ema20 = calculateEMA(closes, 20);
  const rsi = calculateRSI(closes, 14);
  
  const currentClose = closes[closes.length - 1];
  const dist20 = (currentClose - ema20) / ema20;
  
  if (rsi > params.entryMaxRSI) {
    return { signal: false, reason: "RSI_TOO_HIGH" };
  }
  
  if (dist20 > params.entryMaxDist20) {
    return { signal: false, reason: "TOO_FAR_FROM_EMA20" };
  }
  
  if (ema5 <= ema10 || ema10 <= ema20) {
    return { signal: false, reason: "EMA_NOT_ALIGNED" };
  }
  
  const recentAmps = lookback.slice(-10).map(k => (k.high - k.low) / k.low);
  const prevAmps = lookback.slice(-20, -10).map(k => (k.high - k.low) / k.low);
  const avgRecent = recentAmps.reduce((a, b) => a + b, 0) / recentAmps.length;
  const avgPrev = prevAmps.reduce((a, b) => a + b, 0) / prevAmps.length;
  
  if (avgRecent > avgPrev * params.squeezeRatio) {
    return { signal: false, reason: "NO_SQUEEZE" };
  }
  
  return { signal: true, reason: "ENTRY_SIGNAL" };
}

function checkShortSignal(
  klines: RawKline[],
  index: number,
  params: ShortParams
): { signal: boolean; reason: string } {
  if (index < 30) return { signal: false, reason: "INSUFFICIENT_DATA" };
  
  const lookback = klines.slice(Math.max(0, index - 30), index + 1);
  const closes = lookback.map(k => k.close);
  
  const ema20 = calculateEMA(closes, 20);
  const rsi = calculateRSI(closes, 14);
  
  const currentClose = closes[closes.length - 1];
  const dist20 = (ema20 - currentClose) / ema20;
  
  if (rsi < params.minRSIToShort) {
    return { signal: false, reason: "RSI_TOO_LOW" };
  }
  
  if (dist20 > params.maxDownDist20Entry) {
    return { signal: false, reason: "TOO_FAR_BELOW_EMA20" };
  }
  
  const currentBar = klines[index];
  const wickBody = (currentBar.high - Math.max(currentBar.open, currentBar.close)) / 
    Math.abs(currentBar.close - currentBar.open + 0.0001);
  
  if (wickBody < params.wickBodyRatio) {
    return { signal: false, reason: "NO_REJECTION_WICK" };
  }
  
  return { signal: true, reason: "SHORT_ENTRY_SIGNAL" };
}

function calculateEMA(data: number[], period: number): number {
  if (data.length < period) return data[data.length - 1];
  
  const k = 2 / (period + 1);
  let ema = data.slice(0, period).reduce((a, b) => a + b, 0) / period;
  
  for (let i = period; i < data.length; i++) {
    ema = data[i] * k + ema * (1 - k);
  }
  
  return ema;
}

function calculateRSI(data: number[], period: number = 14): number {
  if (data.length < period + 1) return 50;
  
  let gains = 0;
  let losses = 0;
  
  for (let i = data.length - period; i < data.length; i++) {
    const change = data[i] - data[i - 1];
    if (change > 0) gains += change;
    else losses -= change;
  }
  
  if (losses === 0) return 100;
  const rs = gains / losses;
  return 100 - (100 / (1 + rs));
}

function checkExitCondition(
  klines: RawKline[],
  index: number,
  entryPrice: number,
  side: "LONG" | "SHORT",
  params: LongParams | ShortParams,
  barsHeld: number
): { exit: boolean; reason: string } {
  if (index < 20) return { exit: false, reason: "" };
  
  const currentBar = klines[index];
  const closes = klines.slice(Math.max(0, index - 20), index + 1).map(k => k.close);
  const ema10 = calculateEMA(closes, 10);
  const ema20 = calculateEMA(closes, 20);
  const rsi = calculateRSI(closes, 14);
  
  if (side === "LONG") {
    const lp = params as LongParams;
    
    if (rsi > 75) {
      return { exit: true, reason: "RSI_OVERHEAT" };
    }
    
    if (currentBar.close < ema20 * (1 - lp.emaRetestBand)) {
      return { exit: true, reason: "BELOW_EMA20" };
    }
    
    if (barsHeld >= lp.stallBars && currentBar.close < entryPrice) {
      return { exit: true, reason: "STALL_EXIT" };
    }
  } else {
    const sp = params as ShortParams;
    
    if (sp.hardExitAboveEma20 && currentBar.close > ema20) {
      return { exit: true, reason: "ABOVE_EMA20" };
    }
    
    if (barsHeld >= sp.timeStopBars) {
      return { exit: true, reason: "TIME_STOP" };
    }
  }
  
  return { exit: false, reason: "" };
}

export function runProBacktest(
  klines: RawKline[],
  params: LongParams | ShortParams,
  config: ProBacktestConfig,
  fundingRates: FundingRate[] = [],
  currentFundingRate: number = 0.0001,
  startTime?: number,
  endTime?: number
): ProBacktestResult {
  const { priceMode, costModel, side, initialEquity, leverage, riskPerTrade } = config;
  
  let equity = initialEquity;
  let cash = initialEquity;
  const trades: TradeRecord[] = [];
  const equityCurve: { t: number; equity: number }[] = [];
  const regimePerformance: Record<string, { trades: number; pnl: number; winRate: number; wins: number }> = {};
  
  let position: {
    entryPrice: number;
    entryTime: number;
    entryIndex: number;
    qty: number;
    notional: number;
    regime: string;
    entrySlippageCost: number;
    entryFeeCost: number;
  } | null = null;
  
  let maxEquity = initialEquity;
  let maxDrawdownPct = 0;
  let totalFeeCost = 0;
  let totalSlippageCost = 0;
  let totalFundingCost = 0;
  let fundingEventsCount = 0;
  let consecutiveLosses = 0;
  let maxConsecutiveLosses = 0;
  let holdingBarsSum = 0;
  
  const startIdx = startTime ? klines.findIndex(k => k.openTime >= startTime) : 0;
  const endIdx = endTime ? klines.findIndex(k => k.openTime > endTime) : klines.length;
  const effectiveEndIdx = endIdx === -1 ? klines.length : endIdx;
  
  for (let i = Math.max(startIdx, 30); i < effectiveEndIdx - 1; i++) {
    const bar = klines[i];
    const regime = classifyRegime(klines, i);
    
    if (!position) {
      const { signal, reason } = side === "LONG"
        ? checkLongSignal(klines, i, params as LongParams)
        : checkShortSignal(klines, i, params as ShortParams);
      
      if (signal) {
        const rawPrice = getExecutionPrice(klines, i, priceMode, true);
        const slippagePct = calculateDynamicSlippage(
          klines.slice(Math.max(0, i - 14), i + 1),
          rawPrice,
          costModel.slippageBase,
          costModel.slippageK
        );
        const execPrice = applySlippage(rawPrice, slippagePct, side, true);
        
        const riskAmount = equity * (riskPerTrade / 100);
        const positionSize = (riskAmount * leverage) / execPrice;
        const notional = positionSize * execPrice;
        
        const feeCost = notional * costModel.feeRate;
        const slippageCost = notional * slippagePct;
        
        cash -= feeCost;
        totalFeeCost += feeCost;
        totalSlippageCost += slippageCost;
        
        position = {
          entryPrice: execPrice,
          entryTime: bar.openTime,
          entryIndex: i,
          qty: positionSize,
          notional,
          regime,
          entrySlippageCost: slippageCost,
          entryFeeCost: feeCost,
        };
      }
    } else {
      const barsHeld = i - position.entryIndex;
      
      const priceDiff = side === "LONG"
        ? bar.close - position.entryPrice
        : position.entryPrice - bar.close;
      const unrealizedPnl = priceDiff * position.qty;
      
      const currentEquity = cash + position.notional + unrealizedPnl;
      if (currentEquity > maxEquity) maxEquity = currentEquity;
      const currentDD = ((maxEquity - currentEquity) / maxEquity) * 100;
      if (currentDD > maxDrawdownPct) maxDrawdownPct = currentDD;
      
      const { exit, reason } = checkExitCondition(
        klines, i, position.entryPrice, side, params, barsHeld
      );
      
      if (exit) {
        const rawExitPrice = getExecutionPrice(klines, i, priceMode, false);
        const exitSlippagePct = calculateDynamicSlippage(
          klines.slice(Math.max(0, i - 14), i + 1),
          rawExitPrice,
          costModel.slippageBase,
          costModel.slippageK
        );
        const execExitPrice = applySlippage(rawExitPrice, exitSlippagePct, side, false);
        
        const exitFeeCost = position.notional * costModel.feeRate;
        const exitSlippageCost = position.notional * exitSlippagePct;
        
        const pricePnl = side === "LONG"
          ? (execExitPrice - position.entryPrice) * position.qty
          : (position.entryPrice - execExitPrice) * position.qty;
        
        let fundingCostForTrade = 0;
        let fundingEventsForTrade = 0;
        
        if (costModel.includeFunding) {
          if (costModel.fundingMode === "HISTORICAL" && fundingRates.length > 0) {
            const fundResult = calculateFundingCost(
              position.notional,
              fundingRates,
              position.entryTime,
              bar.openTime,
              side
            );
            fundingCostForTrade = fundResult.cost;
            fundingEventsForTrade = fundResult.eventsCount;
          } else {
            const holdingTimeMs = bar.openTime - position.entryTime;
            const fundResult = approximateFundingCost(
              position.notional,
              currentFundingRate,
              holdingTimeMs,
              side
            );
            fundingCostForTrade = fundResult.cost;
            fundingEventsForTrade = fundResult.eventsCount;
          }
        }
        
        totalFeeCost += exitFeeCost;
        totalSlippageCost += exitSlippageCost;
        totalFundingCost += fundingCostForTrade;
        fundingEventsCount += fundingEventsForTrade;
        
        const netPnl = pricePnl - exitFeeCost - exitSlippageCost - fundingCostForTrade;
        cash += position.notional + netPnl;
        
        const trade: TradeRecord = {
          entryTime: position.entryTime,
          entryPrice: position.entryPrice,
          exitTime: bar.openTime,
          exitPrice: execExitPrice,
          qty: position.qty,
          notional: position.notional,
          pnl: netPnl,
          feeCost: position.entryFeeCost + exitFeeCost,
          slippageCost: position.entrySlippageCost + exitSlippageCost,
          fundingCost: fundingCostForTrade,
          holdingBars: barsHeld,
          regime: position.regime,
        };
        trades.push(trade);
        holdingBarsSum += barsHeld;
        
        if (!regimePerformance[position.regime]) {
          regimePerformance[position.regime] = { trades: 0, pnl: 0, winRate: 0, wins: 0 };
        }
        regimePerformance[position.regime].trades++;
        regimePerformance[position.regime].pnl += netPnl;
        if (netPnl > 0) regimePerformance[position.regime].wins++;
        
        if (netPnl < 0) {
          consecutiveLosses++;
          if (consecutiveLosses > maxConsecutiveLosses) {
            maxConsecutiveLosses = consecutiveLosses;
          }
        } else {
          consecutiveLosses = 0;
        }
        
        equity = cash;
        position = null;
      }
    }
    
    const currentEquity = position
      ? cash + position.notional + (side === "LONG"
          ? (bar.close - position.entryPrice) * position.qty
          : (position.entryPrice - bar.close) * position.qty)
      : cash;
    
    equityCurve.push({ t: bar.openTime, equity: currentEquity });
  }
  
  for (const regime of Object.keys(regimePerformance)) {
    const rp = regimePerformance[regime];
    rp.winRate = rp.trades > 0 ? (rp.wins / rp.trades) * 100 : 0;
  }
  
  const winningTrades = trades.filter(t => t.pnl > 0);
  const losingTrades = trades.filter(t => t.pnl <= 0);
  const totalGains = winningTrades.reduce((sum, t) => sum + t.pnl, 0);
  const totalLosses = Math.abs(losingTrades.reduce((sum, t) => sum + t.pnl, 0));
  
  const grossReturnPct = ((equity + totalFeeCost + totalSlippageCost + totalFundingCost - initialEquity) / initialEquity) * 100;
  const netReturnPct = ((equity - initialEquity) / initialEquity) * 100;
  
  const daysInData = klines.length > 0 
    ? (klines[klines.length - 1].openTime - klines[0].openTime) / (24 * 60 * 60 * 1000)
    : 1;
  
  const returns = equityCurve.map((e, i) => 
    i === 0 ? 0 : (e.equity - equityCurve[i-1].equity) / equityCurve[i-1].equity
  );
  const avgReturn = returns.reduce((a, b) => a + b, 0) / returns.length;
  const variance = returns.reduce((sum, r) => sum + Math.pow(r - avgReturn, 2), 0) / returns.length;
  const stdDev = Math.sqrt(variance);
  const sharpeRatio = stdDev > 0 ? (avgReturn * Math.sqrt(365 * 48)) / (stdDev * Math.sqrt(365 * 48)) : 0;
  
  const negativeReturns = returns.filter(r => r < 0);
  const negVariance = negativeReturns.length > 0
    ? negativeReturns.reduce((sum, r) => sum + Math.pow(r, 2), 0) / negativeReturns.length
    : 0;
  const sortino = negVariance > 0 ? avgReturn / Math.sqrt(negVariance) : 0;
  
  const costBreakdown: ProCostBreakdown = {
    totalFeeCost,
    totalSlippageCost,
    totalFundingCost,
    avgSlippageBps: trades.length > 0 
      ? (totalSlippageCost / trades.reduce((s, t) => s + t.notional, 0)) * 10000 
      : 0,
    fundingEventsCount,
    netCostPct: ((totalFeeCost + totalSlippageCost + totalFundingCost) / initialEquity) * 100,
  };
  
  const metrics: ProBacktestMetrics = {
    returnPct: netReturnPct,
    maxDDPct: maxDrawdownPct,
    trades: trades.length,
    winRate: trades.length > 0 ? (winningTrades.length / trades.length) * 100 : 0,
    profitFactor: totalLosses > 0 ? totalGains / totalLosses : totalGains > 0 ? 999 : 0,
    feesRatio: trades.length > 0 ? totalFeeCost / (Math.abs(totalGains) + Math.abs(totalLosses) + 0.01) : 0,
    score: 0,
    grossReturnPct,
    netReturnPct,
    costBreakdown,
    avgHoldingBars: trades.length > 0 ? holdingBarsSum / trades.length : 0,
    maxConsecutiveLosses,
    sharpeRatio,
    sortino,
    tradesPerDay: daysInData > 0 ? trades.length / daysInData : 0,
  };
  
  metrics.score = calculateProScore(metrics);
  
  return {
    metrics,
    trades,
    equityCurve,
    regimePerformance,
  };
}

function calculateProScore(metrics: ProBacktestMetrics): number {
  const returnFactor = metrics.netReturnPct / (metrics.maxDDPct + 1e-6);
  const tradesFactor = Math.log(metrics.trades + 1);
  const winRateFactor = metrics.winRate / 100;
  const pfFactor = Math.min(metrics.profitFactor, 5) / 5;
  const costPenalty = Math.max(0, 1 - metrics.costBreakdown.netCostPct / 10);
  
  const score = returnFactor * tradesFactor * winRateFactor * pfFactor * costPenalty * 10;
  
  return Math.round(score * 100) / 100;
}

export function runHoldoutValidation(
  klines: RawKline[],
  params: LongParams | ShortParams,
  config: ProBacktestConfig,
  fundingRates: FundingRate[],
  currentFundingRate: number,
  holdoutPct: number = 0.2
): { passed: boolean; metrics: ProBacktestMetrics; mainMetrics: ProBacktestMetrics } {
  const splitIndex = Math.floor(klines.length * (1 - holdoutPct));
  const mainKlines = klines.slice(0, splitIndex);
  const holdoutKlines = klines.slice(splitIndex);
  
  const mainResult = runProBacktest(mainKlines, params, config, fundingRates, currentFundingRate);
  const holdoutResult = runProBacktest(holdoutKlines, params, config, fundingRates, currentFundingRate);
  
  const passed = holdoutResult.metrics.netReturnPct > 0 && 
    holdoutResult.metrics.trades >= 3 &&
    holdoutResult.metrics.winRate >= 40;
  
  return {
    passed,
    metrics: holdoutResult.metrics,
    mainMetrics: mainResult.metrics,
  };
}

export function runRobustnessTest(
  klines: RawKline[],
  baseParams: LongParams | ShortParams,
  config: ProBacktestConfig,
  fundingRates: FundingRate[],
  currentFundingRate: number,
  perturbPct: number = 0.1
): { passed: boolean; scores: number[]; avgScoreChange: number } {
  const baseResult = runProBacktest(klines, baseParams, config, fundingRates, currentFundingRate);
  const baseScore = baseResult.metrics.score;
  
  const perturbedScores: number[] = [];
  const paramKeys = Object.keys(baseParams) as (keyof typeof baseParams)[];
  
  for (const key of paramKeys) {
    const value = baseParams[key];
    if (typeof value !== "number") continue;
    
    for (const direction of [-1, 1]) {
      const perturbedParams = { ...baseParams };
      (perturbedParams as any)[key] = value * (1 + direction * perturbPct);
      
      try {
        const result = runProBacktest(klines, perturbedParams as any, config, fundingRates, currentFundingRate);
        perturbedScores.push(result.metrics.score);
      } catch {
        perturbedScores.push(0);
      }
    }
  }
  
  const avgScore = perturbedScores.length > 0 
    ? perturbedScores.reduce((a, b) => a + b, 0) / perturbedScores.length 
    : 0;
  const avgScoreChange = baseScore > 0 ? ((avgScore - baseScore) / baseScore) * 100 : -100;
  
  const passed = avgScoreChange > -40;
  
  return { passed, scores: perturbedScores, avgScoreChange };
}
