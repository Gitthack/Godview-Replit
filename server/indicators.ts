import { config } from "./config";
import type { RawKline } from "./binance";
import type { Signal, SignalMetrics, SignalColor } from "@shared/schema";

export function calculateEMA(data: number[], period: number): number[] {
  if (data.length < period) return [];
  
  const k = 2 / (period + 1);
  const ema: number[] = [];
  
  let sum = 0;
  for (let i = 0; i < period; i++) {
    sum += data[i];
  }
  ema.push(sum / period);
  
  for (let i = period; i < data.length; i++) {
    ema.push(data[i] * k + ema[ema.length - 1] * (1 - k));
  }
  
  return ema;
}

export function calculateRSI(closes: number[], period: number = 14): number[] {
  if (closes.length < period + 1) return [];
  
  const gains: number[] = [];
  const losses: number[] = [];
  
  for (let i = 1; i < closes.length; i++) {
    const diff = closes[i] - closes[i - 1];
    gains.push(diff > 0 ? diff : 0);
    losses.push(diff < 0 ? -diff : 0);
  }
  
  const rsi: number[] = [];
  
  let avgGain = 0;
  let avgLoss = 0;
  for (let i = 0; i < period; i++) {
    avgGain += gains[i];
    avgLoss += losses[i];
  }
  avgGain /= period;
  avgLoss /= period;
  
  const rs = avgLoss === 0 ? 100 : avgGain / avgLoss;
  rsi.push(100 - 100 / (1 + rs));
  
  for (let i = period; i < gains.length; i++) {
    avgGain = (avgGain * (period - 1) + gains[i]) / period;
    avgLoss = (avgLoss * (period - 1) + losses[i]) / period;
    const rs = avgLoss === 0 ? 100 : avgGain / avgLoss;
    rsi.push(100 - 100 / (1 + rs));
  }
  
  return rsi;
}

function calculateAmplitude(kline: RawKline): number {
  return (kline.high - kline.low) / kline.close;
}

function calculateRange(klines: RawKline[]): number {
  if (klines.length === 0) return 0;
  let high = -Infinity;
  let low = Infinity;
  for (const k of klines) {
    high = Math.max(high, k.high);
    low = Math.min(low, k.low);
  }
  const lastClose = klines[klines.length - 1].close;
  return (high - low) / lastClose;
}

export function calculateSignal(klines: RawKline[]): Signal {
  const minKlines = 60;
  
  if (klines.length < minKlines) {
    return {
      color: "GRAY",
      reasons: [`Insufficient data: ${klines.length} klines (need ${minKlines})`],
      metrics: null,
    };
  }
  
  const closes = klines.map((k) => k.close);
  const volumes = klines.map((k) => k.volume);
  
  const ema5Values = calculateEMA(closes, 5);
  const ema10Values = calculateEMA(closes, 10);
  const ema20Values = calculateEMA(closes, 20);
  const rsiValues = calculateRSI(closes, config.rsiPeriod);
  
  if (ema5Values.length < 2 || ema10Values.length < 2 || ema20Values.length < 2 || rsiValues.length < 1) {
    return {
      color: "GRAY",
      reasons: ["Insufficient indicator data"],
      metrics: null,
    };
  }
  
  const ema5 = ema5Values[ema5Values.length - 1];
  const ema10 = ema10Values[ema10Values.length - 1];
  const ema20 = ema20Values[ema20Values.length - 1];
  const ema10Prev = ema10Values[ema10Values.length - 2];
  const rsi = rsiValues[rsiValues.length - 1];
  
  const lastClose = closes[closes.length - 1];
  const prevClose = closes[closes.length - 2];
  const lastKlineChangePercent = ((lastClose - prevClose) / prevClose) * 100;
  
  const recentKlines = klines.slice(-config.squeezeLookback);
  const prevKlines = klines.slice(-config.squeezeLookback * 2, -config.squeezeLookback);
  
  let avgAmpRecent = 0;
  for (const k of recentKlines) {
    avgAmpRecent += calculateAmplitude(k);
  }
  avgAmpRecent /= recentKlines.length;
  
  let avgAmpPrev = 0;
  if (prevKlines.length > 0) {
    for (const k of prevKlines) {
      avgAmpPrev += calculateAmplitude(k);
    }
    avgAmpPrev /= prevKlines.length;
  } else {
    avgAmpPrev = avgAmpRecent * 1.5;
  }
  
  const rangeRecent = calculateRange(recentKlines);
  
  const volNow = volumes[volumes.length - 1];
  const volRecent = volumes.slice(-config.volLookback);
  const volAvg = volRecent.reduce((a, b) => a + b, 0) / volRecent.length;
  
  const priceDistance = (lastClose - ema20) / ema20;
  
  const metrics: SignalMetrics = {
    ema5,
    ema10,
    ema20,
    rsi,
    avgAmpRecent,
    avgAmpPrev,
    rangeRecent,
    volNow,
    volAvg,
    priceDistance,
    lastKlineChangePercent,
  };
  
  const reasons: string[] = [];
  
  const isOverheat = rsi > config.overheatRSI || priceDistance > config.overheatDistance;
  if (isOverheat) {
    if (rsi > config.overheatRSI) reasons.push(`RSI > ${config.overheatRSI} (${rsi.toFixed(2)})`);
    if (priceDistance > config.overheatDistance) reasons.push(`Price > ${(config.overheatDistance * 100).toFixed(1)}% above EMA20`);
    return { color: "RED", reasons, metrics };
  }
  
  const isSqueeze = avgAmpRecent < avgAmpPrev * config.squeezeRatio && rangeRecent < config.rangeMax;
  
  const ema10Slope = ema10 - ema10Prev;
  const isMaRestart = ema5 > ema10 && ema10Slope > 0 && lastClose >= ema20;
  
  const isVolumeConfirm = volNow > volAvg * config.volMultiplier;
  
  if (isSqueeze) reasons.push("Volatility squeeze detected");
  if (isMaRestart) reasons.push("MA restart pattern (EMA5>EMA10, positive slope, above EMA20)");
  if (isVolumeConfirm) reasons.push(`Volume spike: ${(volNow / volAvg).toFixed(2)}x average`);
  
  let color: SignalColor = "GRAY";
  
  if (isSqueeze && isMaRestart) {
    if (isVolumeConfirm) {
      color = "YELLOW";
      reasons.unshift("CONFIRM: Ready structure + Volume confirmation");
    } else {
      color = "GREEN";
      reasons.unshift("READY: Compression + MA restart");
    }
  } else if (isSqueeze) {
    reasons.push("Squeeze but no MA restart");
  } else if (isMaRestart) {
    reasons.push("MA restart but no squeeze");
  }
  
  if (color === "GRAY" && reasons.length === 0) {
    reasons.push("No clear pre-rise structure detected");
  }
  
  return { color, reasons, metrics };
}
