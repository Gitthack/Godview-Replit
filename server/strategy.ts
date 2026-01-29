import { config } from "./config";
import type { RawKline } from "./binance";
import { calculateEMA, calculateRSI } from "./indicators";

export type Regime = "PRE_PUMP" | "CONTINUATION" | "PARABOLIC";

export interface RegimeResult {
  regime: Regime;
  reasons: string[];
  metrics: RegimeMetrics;
}

export interface RegimeMetrics {
  rsi: number;
  priceDistance20: number;
  burstPct: number;
  volBurst: number;
  range12: number;
  barsAboveEma20: number;
  ema20Trending: boolean;
}

export interface EntryFilterResult {
  allowed: boolean;
  reasons: string[];
}

export function classifyRegime(klines: RawKline[]): RegimeResult {
  const minKlines = 60;
  
  if (klines.length < minKlines) {
    return {
      regime: "PRE_PUMP",
      reasons: ["Insufficient data for regime classification"],
      metrics: getDefaultMetrics(),
    };
  }

  const closes = klines.map(k => k.close);
  const volumes = klines.map(k => k.volume);
  const highs = klines.map(k => k.high);
  const lows = klines.map(k => k.low);

  const ema20Values = calculateEMA(closes, 20);
  const rsiValues = calculateRSI(closes, config.rsiPeriod);

  if (ema20Values.length < 4 || rsiValues.length < 1) {
    return {
      regime: "PRE_PUMP",
      reasons: ["Insufficient indicator data"],
      metrics: getDefaultMetrics(),
    };
  }

  const lastClose = closes[closes.length - 1];
  const ema20 = ema20Values[ema20Values.length - 1];
  const rsi = rsiValues[rsiValues.length - 1];

  const priceDistance20 = (lastClose - ema20) / ema20;

  const close3BarsAgo = closes[closes.length - 4] || closes[0];
  const burstPct = (lastClose / close3BarsAgo) - 1;

  const volNow = volumes[volumes.length - 1];
  const volRecent = volumes.slice(-20);
  const volAvg = volRecent.reduce((a, b) => a + b, 0) / volRecent.length;
  const volBurst = volNow / volAvg;

  const last12 = klines.slice(-12);
  const maxHigh12 = Math.max(...last12.map(k => k.high));
  const minLow12 = Math.min(...last12.map(k => k.low));
  const range12 = (maxHigh12 - minLow12) / lastClose;

  const lookbackBars = Math.min(config.regime.contLookbackBars, klines.length);
  const recentKlines = klines.slice(-lookbackBars);
  let barsAboveEma20 = 0;
  const recentEma20 = ema20Values.slice(-lookbackBars);
  for (let i = 0; i < recentKlines.length && i < recentEma20.length; i++) {
    if (recentKlines[i].close >= recentEma20[i]) {
      barsAboveEma20++;
    }
  }

  const ema20Now = ema20Values[ema20Values.length - 1];
  const ema20Prev3Avg = (
    ema20Values[ema20Values.length - 2] +
    ema20Values[ema20Values.length - 3] +
    ema20Values[ema20Values.length - 4]
  ) / 3;
  const ema20Trending = ema20Now > ema20Prev3Avg;

  const metrics: RegimeMetrics = {
    rsi,
    priceDistance20,
    burstPct,
    volBurst,
    range12,
    barsAboveEma20,
    ema20Trending,
  };

  const reasons: string[] = [];

  const isParabolic = checkParabolic(metrics, reasons);
  if (isParabolic) {
    return { regime: "PARABOLIC", reasons, metrics };
  }

  const isContinuation = checkContinuation(metrics, lastClose, ema20, reasons);
  if (isContinuation) {
    return { regime: "CONTINUATION", reasons, metrics };
  }

  reasons.push("Default: No parabolic or continuation pattern detected");
  return { regime: "PRE_PUMP", reasons, metrics };
}

function checkParabolic(metrics: RegimeMetrics, reasons: string[]): boolean {
  const { rsi, priceDistance20, burstPct, volBurst } = metrics;
  const cfg = config.regime;

  if (rsi > cfg.paraRSI) {
    reasons.push(`PARABOLIC: RSI ${rsi.toFixed(1)} > ${cfg.paraRSI}`);
    return true;
  }

  if (priceDistance20 > cfg.paraDist20) {
    reasons.push(`PARABOLIC: Price ${(priceDistance20 * 100).toFixed(1)}% above EMA20 > ${(cfg.paraDist20 * 100).toFixed(0)}%`);
    return true;
  }

  if (burstPct > cfg.paraBurstPct) {
    reasons.push(`PARABOLIC: 3-bar burst ${(burstPct * 100).toFixed(1)}% > ${(cfg.paraBurstPct * 100).toFixed(0)}%`);
    return true;
  }

  if (volBurst > cfg.paraVolBurst && burstPct > cfg.paraBurstPctWithVol) {
    reasons.push(`PARABOLIC: Volume burst ${volBurst.toFixed(1)}x with ${(burstPct * 100).toFixed(1)}% move`);
    return true;
  }

  return false;
}

function checkContinuation(
  metrics: RegimeMetrics,
  lastClose: number,
  ema20: number,
  reasons: string[]
): boolean {
  const { rsi, range12, barsAboveEma20, ema20Trending } = metrics;
  const cfg = config.regime;

  if (lastClose < ema20) {
    return false;
  }

  if (!ema20Trending) {
    return false;
  }

  if (range12 >= cfg.contRange12Max) {
    return false;
  }

  if (rsi < cfg.contRsiMin || rsi > cfg.contRsiMax) {
    return false;
  }

  if (barsAboveEma20 < cfg.contMinBarsAboveEma20) {
    return false;
  }

  reasons.push(`CONTINUATION: Trending EMA20, tight range ${(range12 * 100).toFixed(1)}%, RSI ${rsi.toFixed(1)}, ${barsAboveEma20} bars above EMA20`);
  return true;
}

export function checkEntryFilter(
  klines: RawKline[],
  peakHigh: number,
  rsi: number,
  priceDistance20: number
): EntryFilterResult {
  const reasons: string[] = [];
  const cfg = config.entryFilter;

  if (rsi > cfg.entryMaxRSI) {
    reasons.push(`Entry blocked: RSI ${rsi.toFixed(1)} > ${cfg.entryMaxRSI}`);
  }

  if (priceDistance20 > cfg.entryMaxDist20) {
    reasons.push(`Entry blocked: Price ${(priceDistance20 * 100).toFixed(1)}% above EMA20 > ${(cfg.entryMaxDist20 * 100).toFixed(0)}%`);
  }

  const lastClose = klines[klines.length - 1]?.close || 0;
  if (peakHigh > 0 && lastClose >= peakHigh * 0.995) {
    reasons.push(`Entry blocked: Price near peak zone (${lastClose.toFixed(6)} >= ${(peakHigh * 0.995).toFixed(6)})`);
  }

  if (klines.length >= 2) {
    const volumes = klines.map(k => k.volume);
    const volAvg = volumes.slice(-20).reduce((a, b) => a + b, 0) / 20;

    let wickRejectCount = 0;
    for (let i = klines.length - 2; i < klines.length; i++) {
      const k = klines[i];
      const body = Math.abs(k.close - k.open);
      const upperWick = k.high - Math.max(k.close, k.open);
      const vol = k.volume;

      if (body > 0 && upperWick / body > cfg.wickBodyRatio && vol > volAvg * cfg.wickVolMultiplier) {
        wickRejectCount++;
      }
    }

    if (wickRejectCount >= 2) {
      reasons.push("Entry blocked: Consecutive upper wick rejections with volume");
    }
  }

  return {
    allowed: reasons.length === 0,
    reasons,
  };
}

export function checkContinuationTrigger(
  klines: RawKline[],
  regime: Regime
): boolean {
  if (regime !== "CONTINUATION") return false;
  if (klines.length < 20) return false;

  const closes = klines.map(k => k.close);
  const volumes = klines.map(k => k.volume);

  const ema10Values = calculateEMA(closes, 10);
  const ema20Values = calculateEMA(closes, 20);

  if (ema10Values.length < 2 || ema20Values.length < 2) return false;

  const lastClose = closes[closes.length - 1];
  const ema10 = ema10Values[ema10Values.length - 1];
  const ema20 = ema20Values[ema20Values.length - 1];
  const ema20Prev = ema20Values[ema20Values.length - 2];

  const volNow = volumes[volumes.length - 1];
  const volAvg = volumes.slice(-20).reduce((a, b) => a + b, 0) / 20;

  const isTrendConfirm = lastClose > ema10 && ema10 > ema20 && ema20 > ema20Prev;
  const hasVolume = volNow > volAvg * config.continuation.triggerVolMultiplier;

  return isTrendConfirm && hasVolume;
}

export interface RetestCheckResult {
  retestSeen: boolean;
  reclaimSeen: boolean;
  volumePatternOk: boolean;
}

export function checkContinuationRetest(
  klines: RawKline[],
  watchStartIndex: number
): RetestCheckResult {
  if (klines.length < watchStartIndex + 2) {
    return { retestSeen: false, reclaimSeen: false, volumePatternOk: false };
  }

  const closes = klines.map(k => k.close);
  const volumes = klines.map(k => k.volume);
  const ema10Values = calculateEMA(closes, 10);
  const ema20Values = calculateEMA(closes, 20);

  if (ema10Values.length < 2 || ema20Values.length < 2) {
    return { retestSeen: false, reclaimSeen: false, volumePatternOk: false };
  }

  const volAvg = volumes.slice(-20).reduce((a, b) => a + b, 0) / 20;

  const watchKlines = klines.slice(watchStartIndex);
  let retestSeen = false;
  let reclaimSeen = false;
  let volumePatternOk = false;
  let retestIdx = -1;

  for (let i = 0; i < watchKlines.length; i++) {
    const globalIdx = watchStartIndex + i;
    if (globalIdx >= ema20Values.length) continue;

    const k = watchKlines[i];
    const ema20 = ema20Values[globalIdx];
    const ema10 = ema10Values[globalIdx];
    const retestBand = ema20 * (1 + config.continuation.retestBand);

    if (!retestSeen && k.low <= retestBand && k.close >= ema20) {
      retestSeen = true;
      retestIdx = i;
      if (k.volume < volAvg) {
        volumePatternOk = true;
      }
    }

    if (retestSeen && i > retestIdx) {
      const isGreen = k.close > k.open;
      if (k.close >= ema10 || (k.close >= ema20 && isGreen)) {
        reclaimSeen = true;
        if (k.volume > volAvg * config.continuation.reclaimVolMultiplier) {
          volumePatternOk = true;
        }
        break;
      }
    }
  }

  return { retestSeen, reclaimSeen, volumePatternOk };
}

function getDefaultMetrics(): RegimeMetrics {
  return {
    rsi: 50,
    priceDistance20: 0,
    burstPct: 0,
    volBurst: 1,
    range12: 0.05,
    barsAboveEma20: 0,
    ema20Trending: false,
  };
}
