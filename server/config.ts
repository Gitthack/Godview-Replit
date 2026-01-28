export const config = {
  binance: {
    // Use testnet by default as main API is geo-restricted in some regions
    baseUrl: process.env.BINANCE_BASE_URL || "https://testnet.binancefuture.com",
    apiKey: process.env.BINANCE_API_KEY || "",
  },
  
  interval: "30m",
  topLimit: 50,
  refreshTopSeconds: 60,
  pollTopSeconds: 8,
  pollKlinesSeconds: 15,
  
  cacheTTLTopMs: 60000,
  cacheTTLKlineMs: 300000, // 5 minutes for faster response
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
  
  paper: {
    initialEquityUSDT: 10000,
    riskPerTrade: 0.01,
    leverage: 3,
    feeRate: 0.0004,
    maxOpenPositions: 3,
    tradeOnSignal: "CONFIRM" as const,
    minStopLossPct: 0.02,
    takeProfitRR: 2,
  },
};
