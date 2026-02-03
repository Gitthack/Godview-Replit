/**
 * Hard Guard Validation Module
 * 
 * Implements strict validation rules to filter out suspicious trading results.
 * Any violation results in the candidate being flagged and hidden from Top Results.
 * 
 * Rules:
 * H1: Entry/exit price out of candle OHLC range
 * H2: Time travel (exit before entry, or same-bar execution)
 * H3: Insufficient data (candles < required minimum)
 * H4: Missing fees (trades > 0 but no fees)
 * H5: Abnormal drawdown (trades >= 30 but MaxDD < 1%)
 * H6: Abnormal win rate (trades >= 30 but WR < 15%)
 * H7: Abnormal return/DD ratio (trades >= 30 but Return/DD > 30)
 * H8: Abnormal frequency (trades/day > 120)
 * H9: Non-conservative matching (close-price or same-bar execution detected)
 * H10: Live markPrice unavailable but still trading/calculating PnL
 */

export interface TradeRecord {
  symbol: string;
  side: 'LONG' | 'SHORT';
  entryTime: number;
  entryPrice: number;
  exitTime: number;
  exitPrice: number;
  qty: number;
  notional: number;
  fee: number;
  funding?: number;
  exitReason?: string;
  pnl: number;
}

export interface CandleData {
  openTime: number;
  closeTime: number;
  open: number;
  high: number;
  low: number;
  close: number;
  volume: number;
}

export interface BacktestStats {
  totalTrades: number;
  winRate: number;
  returnPct: number;
  maxDrawdownPct: number;
  totalFees: number;
  totalNotional: number;
  initialEquity: number;
  finalEquity: number;
  durationDays: number;
  profitFactor?: number;
  avgWin?: number;
  avgLoss?: number;
}

export interface ValidationConfig {
  feeRate: number;
  interval: string;
  minBarsRequired: number;
  lookbackPeriod: number;
}

export interface HardValidationResult {
  ok: boolean;
  reasons: string[];
  ruleViolations: string[];
}

const INTERVAL_MS: Record<string, number> = {
  '1m': 60 * 1000,
  '5m': 5 * 60 * 1000,
  '15m': 15 * 60 * 1000,
  '30m': 30 * 60 * 1000,
  '1h': 60 * 60 * 1000,
  '4h': 4 * 60 * 60 * 1000,
  '1d': 24 * 60 * 60 * 1000,
};

function findCandleForTime(candles: CandleData[], timeMs: number): CandleData | null {
  for (const c of candles) {
    if (timeMs >= c.openTime && timeMs <= c.closeTime) {
      return c;
    }
  }
  return null;
}

function isPriceInRange(price: number, candle: CandleData, tolerance: number = 0.001): boolean {
  const low = candle.low * (1 - tolerance);
  const high = candle.high * (1 + tolerance);
  return price >= low && price <= high;
}

export function hardValidate(
  stats: BacktestStats,
  trades: TradeRecord[],
  candles: CandleData[],
  config: ValidationConfig
): HardValidationResult {
  const reasons: string[] = [];
  const ruleViolations: string[] = [];

  const intervalMs = INTERVAL_MS[config.interval] || 30 * 60 * 1000;

  // H1: Entry/exit price out of candle OHLC range
  let priceOutOfRangeCount = 0;
  for (const trade of trades) {
    const entryCandle = findCandleForTime(candles, trade.entryTime);
    const exitCandle = findCandleForTime(candles, trade.exitTime);

    if (entryCandle && !isPriceInRange(trade.entryPrice, entryCandle)) {
      priceOutOfRangeCount++;
    }
    if (exitCandle && !isPriceInRange(trade.exitPrice, exitCandle)) {
      priceOutOfRangeCount++;
    }
  }
  if (priceOutOfRangeCount > 0) {
    ruleViolations.push('H1');
    reasons.push(`H1: ${priceOutOfRangeCount} entry/exit prices outside candle OHLC range`);
  }

  // H2: Time travel (exit before entry, or same-bar execution for entry)
  let timeTravelCount = 0;
  let sameBarEntryCount = 0;
  for (const trade of trades) {
    if (trade.exitTime <= trade.entryTime) {
      timeTravelCount++;
    }
    const entryCandle = findCandleForTime(candles, trade.entryTime);
    if (entryCandle) {
      const signalBarEnd = entryCandle.closeTime;
      if (trade.entryTime < signalBarEnd) {
        sameBarEntryCount++;
      }
    }
  }
  if (timeTravelCount > 0) {
    ruleViolations.push('H2');
    reasons.push(`H2: ${timeTravelCount} trades with exitTime <= entryTime`);
  }
  if (sameBarEntryCount > trades.length * 0.1 && trades.length >= 5) {
    ruleViolations.push('H2');
    reasons.push(`H2: ${sameBarEntryCount}/${trades.length} trades executed on signal bar (future function)`);
  }

  // H3: Insufficient data
  const minBars = Math.max(60, config.lookbackPeriod * 3, config.minBarsRequired);
  if (candles.length < minBars) {
    ruleViolations.push('H3');
    reasons.push(`H3: Only ${candles.length} candles, need >= ${minBars}`);
  }

  // H4: Missing fees
  if (stats.totalTrades > 0 && stats.totalFees === 0) {
    ruleViolations.push('H4');
    reasons.push(`H4: ${stats.totalTrades} trades but totalFees=0`);
  }
  const theoreticalMinFees = stats.totalNotional * config.feeRate * 0.8;
  if (stats.totalTrades > 0 && stats.totalFees > 0 && stats.totalFees < theoreticalMinFees) {
    ruleViolations.push('H4');
    reasons.push(`H4: Fees ${stats.totalFees.toFixed(2)} < theoretical min ${theoreticalMinFees.toFixed(2)}`);
  }

  // H5: Abnormal drawdown (too small)
  if (stats.totalTrades >= 30 && stats.maxDrawdownPct < 1.0) {
    ruleViolations.push('H5');
    reasons.push(`H5: MaxDD=${stats.maxDrawdownPct.toFixed(2)}% too small for ${stats.totalTrades} trades`);
  }

  // H6: Abnormal win rate (too low)
  if (stats.totalTrades >= 30 && stats.winRate < 15) {
    ruleViolations.push('H6');
    reasons.push(`H6: WinRate=${stats.winRate.toFixed(1)}% abnormally low`);
  }

  // H7: Abnormal return/DD ratio
  if (stats.totalTrades >= 30 && stats.maxDrawdownPct > 0) {
    const returnDDRatio = stats.returnPct / stats.maxDrawdownPct;
    if (returnDDRatio > 30) {
      ruleViolations.push('H7');
      reasons.push(`H7: Return/DD ratio=${returnDDRatio.toFixed(1)} abnormally high`);
    }
  }

  // H8: Abnormal frequency
  if (stats.durationDays > 0) {
    const tradesPerDay = stats.totalTrades / stats.durationDays;
    if (tradesPerDay > 120) {
      ruleViolations.push('H8');
      reasons.push(`H8: ${tradesPerDay.toFixed(1)} trades/day abnormally high for 30m interval`);
    }
  }

  // H9: Non-conservative matching (detecting close-price entries)
  let closeEntryCount = 0;
  for (const trade of trades) {
    const entryCandle = findCandleForTime(candles, trade.entryTime);
    if (entryCandle) {
      const closeDiff = Math.abs(trade.entryPrice - entryCandle.close) / entryCandle.close;
      if (closeDiff < 0.0001) {
        closeEntryCount++;
      }
    }
  }
  if (closeEntryCount > trades.length * 0.8 && trades.length >= 10) {
    ruleViolations.push('H9');
    reasons.push(`H9: ${closeEntryCount}/${trades.length} trades use close price (not conservative)`);
  }

  // Unique violations
  const uniqueViolations = Array.from(new Set(ruleViolations));

  return {
    ok: uniqueViolations.length === 0,
    reasons,
    ruleViolations: uniqueViolations,
  };
}

export function validateLiveMarkPrice(
  markPrice: number,
  lastPrice: number,
  entryPrice: number
): { ok: boolean; reason: string | null } {
  // H10: Live markPrice validation
  if (markPrice === 0 || isNaN(markPrice)) {
    return { ok: false, reason: 'H10: markPrice unavailable (0 or NaN)' };
  }

  // Check for extreme deviation from entry (possible corrupt data)
  if (entryPrice > 0) {
    const deviation = Math.abs(markPrice - entryPrice) / entryPrice;
    if (deviation > 5) {
      return { ok: false, reason: `H10: markPrice ${markPrice} deviates >500% from entry ${entryPrice}` };
    }
  }

  return { ok: true, reason: null };
}

export interface HardGuardStats {
  okCount: number;
  flaggedCount: number;
  reasonTopN: Record<string, number>;
}

export function aggregateHardGuardStats(results: HardValidationResult[]): HardGuardStats {
  let okCount = 0;
  let flaggedCount = 0;
  const reasonCounts: Record<string, number> = {};

  for (const r of results) {
    if (r.ok) {
      okCount++;
    } else {
      flaggedCount++;
      for (const rule of r.ruleViolations) {
        reasonCounts[rule] = (reasonCounts[rule] || 0) + 1;
      }
    }
  }

  const sortedReasons = Object.entries(reasonCounts)
    .sort((a, b) => b[1] - a[1])
    .slice(0, 10);

  return {
    okCount,
    flaggedCount,
    reasonTopN: Object.fromEntries(sortedReasons),
  };
}

export const HARD_GUARD_RULES = {
  H1: 'Entry/exit price outside candle OHLC range',
  H2: 'Time travel or same-bar execution (future function)',
  H3: 'Insufficient candle data',
  H4: 'Missing or insufficient fees',
  H5: 'Abnormally small drawdown',
  H6: 'Abnormally low win rate',
  H7: 'Abnormally high return/DD ratio',
  H8: 'Abnormally high trade frequency',
  H9: 'Non-conservative matching (close price entry)',
  H10: 'Live markPrice unavailable',
};
