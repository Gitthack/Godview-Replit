import { z } from "zod";

export type SignalColor = "GRAY" | "GREEN" | "YELLOW" | "RED";

export const signalColorSchema = z.enum(["GRAY", "GREEN", "YELLOW", "RED"]);

export interface SignalMetrics {
  ema5: number;
  ema10: number;
  ema20: number;
  rsi: number;
  avgAmpRecent: number;
  avgAmpPrev: number;
  rangeRecent: number;
  volNow: number;
  volAvg: number;
  priceDistance: number;
  lastKlineChangePercent: number;
}

export interface Signal {
  color: SignalColor;
  reasons: string[];
  metrics: SignalMetrics | null;
}

export interface TopMover {
  symbol: string;
  lastPrice: string;
  priceChangePercent: string;
  volume: string;
  quoteVolume: string;
  signal: Signal;
}

export interface Kline {
  openTime: number;
  open: number;
  high: number;
  low: number;
  close: number;
  volume: number;
  closeTime: number;
}

export interface KlineData {
  symbol: string;
  klines: Kline[];
  indicators: SignalMetrics | null;
  signal: Signal;
  lastPrice: string;
  priceChangePercent: string;
}

export interface ExitPlanState {
  tp1Done: boolean;
  tp2Done: boolean;
  stallDone: boolean;
  runnerMode: boolean;
  peakHigh: number;
  peakZonePrice: number | null;
  peakZoneTime: number | null;
  retestTime: number | null;
  stallCount: number;
  lastActionCandleTime: number;
  lastKlineUpdateMs: number;
  ema10: number;
  ema20: number;
  recentCloses: number[];
}

export interface Position {
  id: string;
  symbol: string;
  side: "LONG";
  entryPrice: number;
  markPrice: number;
  qty: number;
  qtyRemaining: number;
  notional: number;
  leverage: number;
  unrealizedPnl: number;
  unrealizedPnlPercent: number;
  stopLossPrice: number;
  takeProfitPrice: number;
  openedAt: number;
  signalReason: string;
  exitPlan: ExitPlanState;
}

export interface Trade {
  id: string;
  timestamp: number;
  symbol: string;
  action: "OPEN" | "CLOSE" | "CLOSE_PARTIAL";
  price: number;
  qty: number;
  notional: number;
  fee: number;
  pnl: number | null;
  reason: string;
}

export interface PaperAccountState {
  equity: number;
  cash: number;
  unrealizedPnl: number;
  realizedPnl: number;
  openPositionsCount: number;
  winRate: number;
  totalTrades: number;
  winningTrades: number;
  positions: Position[];
  trades: Trade[];
  isPaused: boolean;
}

export interface ExitPlanSettings {
  lookbackPeak: number;
  peakZoneBuffer: number;
  emaRetestBand: number;
  tp1SellPct: number;
  tp2SellPct: number;
  stallBars: number;
  stallExitPct: number;
  runnerConfirmBars: number;
  nextTouchWindowBars: number;
  minQty: number;
}

export interface PaperSettings {
  initialEquityUSDT: number;
  capitalPerTrade: number;
  riskPerTrade: number;
  leverage: number;
  feeRate: number;
  maxOpenPositions: number;
  tradeOnSignal: "CONFIRM" | "READY";
  minStopLossPct: number;
  takeProfitRR: number;
  exitPlan: ExitPlanSettings;
}

export const exitPlanSettingsSchema = z.object({
  lookbackPeak: z.number().min(20).max(200),
  peakZoneBuffer: z.number().min(0.001).max(0.05),
  emaRetestBand: z.number().min(0.001).max(0.02),
  tp1SellPct: z.number().min(0.1).max(0.8),
  tp2SellPct: z.number().min(0.1).max(0.5),
  stallBars: z.number().min(2).max(10),
  stallExitPct: z.number().min(0.2).max(0.8),
  runnerConfirmBars: z.number().min(1).max(3),
  nextTouchWindowBars: z.number().min(4).max(24),
  minQty: z.number().min(0.00001).max(0.01),
});

export const paperSettingsSchema = z.object({
  initialEquityUSDT: z.number().min(100).max(1000000),
  capitalPerTrade: z.number().min(100).max(100000),
  riskPerTrade: z.number().min(0.001).max(0.1),
  leverage: z.number().min(1).max(20),
  feeRate: z.number().min(0).max(0.01),
  maxOpenPositions: z.number().min(1).max(50),
  tradeOnSignal: z.enum(["CONFIRM", "READY"]),
  minStopLossPct: z.number().min(0.005).max(0.1),
  takeProfitRR: z.number().min(1).max(5),
  exitPlan: exitPlanSettingsSchema,
});

export type InsertPaperSettings = z.infer<typeof paperSettingsSchema>;
