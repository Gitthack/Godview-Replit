export const config = {
  binance: {
    baseUrl: process.env.BINANCE_BASE_URL || "https://testnet.binancefuture.com",
    apiKey: process.env.BINANCE_API_KEY || "",
  },
  
  interval: "30m",
  topLimit: 50,
  refreshTopSeconds: 60,
  pollTopSeconds: 8,
  pollKlinesSeconds: 15,
  
  cacheTTLTopMs: 60000,
  cacheTTLKlineMs: 300000,
  cacheTTLExchangeInfoMs: 1800000,
  cacheTTLMarkPriceMs: 8000,
  
  squeezeLookback: 20,
  squeezeRatio: 0.8,
  rangeMax: 0.12,
  volLookback: 20,
  volMultiplier: 1.5,
  rsiPeriod: 14,
  overheatRSI: 75,
  overheatDistance: 0.08,
  signalCooldownMs: 30000,
  
  klineFetchRateLimitPerSecond: 5,
  
  regime: {
    paraRSI: 78,
    paraDist20: 0.10,
    paraBurstPct: 0.18,
    paraVolBurst: 3.0,
    paraBurstPctWithVol: 0.10,
    contRange12Max: 0.10,
    contMinBarsAboveEma20: 32,
    contLookbackBars: 48,
    contRsiMin: 45,
    contRsiMax: 70,
  },
  
  entryFilter: {
    entryMaxRSI: 72,
    entryMaxDist20: 0.08,
    wickBodyRatio: 1.5,
    wickVolMultiplier: 1.5,
  },
  
  continuation: {
    watchExpireBars: 12,
    retestBand: 0.003,
    reclaimVolMultiplier: 1.2,
    triggerVolMultiplier: 1.2,
  },
  
  paper: {
    initialEquityUSDT: 500000,
    capitalPerTrade: 10000,
    riskPerTrade: 0.02,
    leverage: 3,
    feeRate: 0.0004,
    maxOpenPositions: 20,
    tradeOnSignal: "READY" as const,
    minStopLossPct: 0.02,
    takeProfitRR: 2,
    
    exitPlan: {
      lookbackPeak: 96,
      peakZoneBuffer: 0.006,
      emaRetestBand: 0.003,
      tp1SellPct: 0.50,
      tp2SellPct: 0.30,
      stallBars: 4,
      stallExitPct: 0.50,
      runnerConfirmBars: 1,
      runnerConfirmBarsParabolic: 0,
      nextTouchWindowBars: 12,
      minQty: 0.0001,
    },
  },
};
