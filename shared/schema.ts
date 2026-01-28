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

export interface Position {
  id: string;
  symbol: string;
  side: "LONG";
  entryPrice: number;
  markPrice: number;
  qty: number;
  notional: number;
  leverage: number;
  unrealizedPnl: number;
  unrealizedPnlPercent: number;
  stopLossPrice: number;
  takeProfitPrice: number;
  openedAt: number;
  signalReason: string;
}

export interface Trade {
  id: string;
  timestamp: number;
  symbol: string;
  action: "OPEN" | "CLOSE";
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

export interface PaperSettings {
  initialEquityUSDT: number;
  riskPerTrade: number;
  leverage: number;
  feeRate: number;
  maxOpenPositions: number;
  tradeOnSignal: "CONFIRM" | "READY";
  minStopLossPct: number;
  takeProfitRR: number;
}

export const paperSettingsSchema = z.object({
  initialEquityUSDT: z.number().min(100).max(1000000),
  riskPerTrade: z.number().min(0.001).max(0.1),
  leverage: z.number().min(1).max(20),
  feeRate: z.number().min(0).max(0.01),
  maxOpenPositions: z.number().min(1).max(10),
  tradeOnSignal: z.enum(["CONFIRM", "READY"]),
  minStopLossPct: z.number().min(0.005).max(0.1),
  takeProfitRR: z.number().min(1).max(5),
});

export type InsertPaperSettings = z.infer<typeof paperSettingsSchema>;
