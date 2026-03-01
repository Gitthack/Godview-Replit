import { z } from "zod";
import { pgTable, text, real, integer, boolean, jsonb, serial, bigint } from "drizzle-orm/pg-core";
import { createInsertSchema } from "drizzle-zod";

export type SignalColor = "GRAY" | "GREEN" | "YELLOW" | "RED";
export type Regime = "PRE_PUMP" | "CONTINUATION" | "PARABOLIC";
export type EntryMode = "PRE_PUMP_CONFIRM" | "CONTINUATION_RETEST" | "NONE";

export const signalColorSchema = z.enum(["GRAY", "GREEN", "YELLOW", "RED"]);
export const regimeSchema = z.enum(["PRE_PUMP", "CONTINUATION", "PARABOLIC"]);

export interface RegimeInfo {
  regime: Regime;
  reasons: string[];
}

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
  regime?: RegimeInfo;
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
  regime?: RegimeInfo;
  lastPrice: string;
  priceChangePercent: string;
}

export interface WatchState {
  active: boolean;
  symbol: string;
  startedCandleTime: number;
  expireCandleTime: number;
  retestSeen: boolean;
  retestCandleTime: number | null;
  reclaimSeen: boolean;
  peakHigh: number;
  startKlineIndex: number;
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

export type TradeSource = "AUTO" | "MANUAL";

export interface PositionExitFlags {
  didSTOP?: boolean;
  didTP1?: boolean;
  didTP2?: boolean;
  didRUNNER?: boolean;
  didOVERHEAT?: boolean;
  didSTALL?: boolean;
  didTIME?: boolean;
  didDUST?: boolean;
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
  closedAt?: number;
  signalReason: string;
  exitPlan: ExitPlanState;
  entryMode: EntryMode;
  currentRegime: Regime;
  source: TradeSource;
  status?: "OPEN" | "CLOSING" | "CLOSED";
  exitFlags?: PositionExitFlags;
  marginUsed?: number;
  slPct?: number;
  tpPct?: number;
}

export type TradeAction = 
  | "OPEN" | "CLOSE" | "CLOSE_PARTIAL"
  | "OPEN_MANUAL" | "ADD_MANUAL" | "CLOSE_MANUAL_PARTIAL" | "CLOSE_MANUAL_ALL";

export interface Trade {
  id: string;
  timestamp: number;
  symbol: string;
  action: TradeAction;
  price: number;
  qty: number;
  notional: number;
  fee: number;
  pnl: number | null;
  reason: string;
  source?: TradeSource;
}

export interface WeeklySummary {
  weekStart: string;
  weekEnd: string;
  startEquity: number;
  endEquity: number;
  weekReturnPct: number;
  realizedPnl: number;
  unrealizedPnl: number;
  fees: number;
  tradesCount: number;
  winRate: number;
  avgWin: number;
  avgLoss: number;
  profitFactor: number;
  maxDrawdownPct: number;
  topWinners: { symbol: string; pnl: number }[];
  topLosers: { symbol: string; pnl: number }[];
  equityCurve: { t: number; equity: number }[];
  trades: Trade[];
}

export interface ManualOrderRequest {
  symbol: string;
  leverage: number;
  inputType: "NOTIONAL" | "MARGIN";
  amountUSDT: number;
  slPct?: number;
  tpPct?: number;
}

export interface ManualCloseRequest {
  symbol: string;
  closePct: number;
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
  activeWatches: WatchState[];
  manualCapital: {
    initialCapital: number;
    cash: number;
    realizedPnl: number;
    unrealizedPnl: number;
    equity: number;
    maxPerPosition: number;
    leverage: number;
    positionsCount: number;
    maxPositions: number;
  };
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
  runnerConfirmBarsParabolic?: number;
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
  emaRetestBand: z.number().min(0.0005).max(0.02),
  tp1SellPct: z.number().min(0.1).max(0.8),
  tp2SellPct: z.number().min(0.1).max(0.5),
  stallBars: z.number().min(2).max(10),
  stallExitPct: z.number().min(0.2).max(0.8),
  runnerConfirmBars: z.number().min(0).max(5),
  runnerConfirmBarsParabolic: z.number().min(0).max(5).optional(),
  nextTouchWindowBars: z.number().min(1).max(48),
  minQty: z.number().min(0.00001).max(1),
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

export const paperTrades = pgTable("paper_trades", {
  id: serial("id").primaryKey(),
  visibleId: text("visible_id").notNull(),
  timestamp: bigint("timestamp", { mode: "number" }).notNull(),
  symbol: text("symbol").notNull(),
  action: text("action").notNull(),
  price: real("price").notNull(),
  qty: real("qty").notNull(),
  notional: real("notional").notNull(),
  fee: real("fee").notNull(),
  pnl: real("pnl"),
  reason: text("reason").notNull(),
  source: text("source").notNull().default("AUTO"),
});

export const paperPositions = pgTable("paper_positions", {
  id: serial("id").primaryKey(),
  visibleId: text("visible_id").notNull(),
  symbol: text("symbol").notNull().unique(),
  side: text("side").notNull(),
  entryPrice: real("entry_price").notNull(),
  markPrice: real("mark_price").notNull(),
  qty: real("qty").notNull(),
  qtyRemaining: real("qty_remaining").notNull(),
  notional: real("notional").notNull(),
  leverage: integer("leverage").notNull(),
  unrealizedPnl: real("unrealized_pnl").notNull(),
  unrealizedPnlPercent: real("unrealized_pnl_percent").notNull(),
  stopLossPrice: real("stop_loss_price").notNull(),
  takeProfitPrice: real("take_profit_price").notNull(),
  openedAt: bigint("opened_at", { mode: "number" }).notNull(),
  signalReason: text("signal_reason").notNull(),
  exitPlan: jsonb("exit_plan").notNull(),
  entryMode: text("entry_mode").notNull().default("PRE_PUMP_CONFIRM"),
  currentRegime: text("current_regime").notNull().default("PRE_PUMP"),
  source: text("source").notNull().default("AUTO"),
  slPct: real("sl_pct"),
  tpPct: real("tp_pct"),
});

export const paperAccountState = pgTable("paper_account_state", {
  id: serial("id").primaryKey(),
  cash: real("cash").notNull(),
  realizedPnl: real("realized_pnl").notNull(),
  winningTrades: integer("winning_trades").notNull(),
  totalClosedTrades: integer("total_closed_trades").notNull(),
  isPaused: boolean("is_paused").notNull(),
  tradeCounter: integer("trade_counter").notNull(),
  manualCash: real("manual_cash").notNull().default(1000),
  manualRealizedPnl: real("manual_realized_pnl").notNull().default(0),
});

export const insertPaperTradeSchema = createInsertSchema(paperTrades).omit({ id: true });
export const insertPaperPositionSchema = createInsertSchema(paperPositions).omit({ id: true });
export const insertPaperAccountStateSchema = createInsertSchema(paperAccountState).omit({ id: true });

export type InsertPaperTrade = z.infer<typeof insertPaperTradeSchema>;
export type InsertPaperPosition = z.infer<typeof insertPaperPositionSchema>;
export type InsertPaperAccountState = z.infer<typeof insertPaperAccountStateSchema>;
export type SelectPaperTrade = typeof paperTrades.$inferSelect;
export type SelectPaperPosition = typeof paperPositions.$inferSelect;
export type SelectPaperAccountState = typeof paperAccountState.$inferSelect;

export const paperV2Trades = pgTable("paper_v2_trades", {
  id: serial("id").primaryKey(),
  visibleId: text("visible_id").notNull(),
  timestamp: bigint("timestamp", { mode: "number" }).notNull(),
  symbol: text("symbol").notNull(),
  action: text("action").notNull(),
  price: real("price").notNull(),
  qty: real("qty").notNull(),
  notional: real("notional").notNull(),
  fee: real("fee").notNull(),
  pnl: real("pnl"),
  reason: text("reason").notNull(),
  source: text("source").notNull().default("AUTO"),
});

export const paperV2Positions = pgTable("paper_v2_positions", {
  id: serial("id").primaryKey(),
  visibleId: text("visible_id").notNull(),
  symbol: text("symbol").notNull().unique(),
  side: text("side").notNull(),
  entryPrice: real("entry_price").notNull(),
  markPrice: real("mark_price").notNull(),
  qty: real("qty").notNull(),
  qtyRemaining: real("qty_remaining").notNull(),
  notional: real("notional").notNull(),
  leverage: integer("leverage").notNull(),
  unrealizedPnl: real("unrealized_pnl").notNull(),
  unrealizedPnlPercent: real("unrealized_pnl_percent").notNull(),
  stopLossPrice: real("stop_loss_price").notNull(),
  takeProfitPrice: real("take_profit_price").notNull(),
  openedAt: bigint("opened_at", { mode: "number" }).notNull(),
  signalReason: text("signal_reason").notNull(),
  exitPlan: jsonb("exit_plan").notNull(),
  entryMode: text("entry_mode").notNull().default("PRE_PUMP_CONFIRM"),
  currentRegime: text("current_regime").notNull().default("PRE_PUMP"),
  source: text("source").notNull().default("AUTO"),
  slPct: real("sl_pct"),
  tpPct: real("tp_pct"),
});

export const paperV2AccountState = pgTable("paper_v2_account_state", {
  id: serial("id").primaryKey(),
  cash: real("cash").notNull(),
  realizedPnl: real("realized_pnl").notNull(),
  winningTrades: integer("winning_trades").notNull(),
  totalClosedTrades: integer("total_closed_trades").notNull(),
  isPaused: boolean("is_paused").notNull(),
  tradeCounter: integer("trade_counter").notNull(),
  manualCash: real("manual_cash").notNull().default(1000),
  manualRealizedPnl: real("manual_realized_pnl").notNull().default(0),
});

export const insertPaperV2TradeSchema = createInsertSchema(paperV2Trades).omit({ id: true });
export const insertPaperV2PositionSchema = createInsertSchema(paperV2Positions).omit({ id: true });
export const insertPaperV2AccountStateSchema = createInsertSchema(paperV2AccountState).omit({ id: true });

export type InsertPaperV2Trade = z.infer<typeof insertPaperV2TradeSchema>;
export type InsertPaperV2Position = z.infer<typeof insertPaperV2PositionSchema>;
export type InsertPaperV2AccountState = z.infer<typeof insertPaperV2AccountStateSchema>;
export type SelectPaperV2Trade = typeof paperV2Trades.$inferSelect;
export type SelectPaperV2Position = typeof paperV2Positions.$inferSelect;
export type SelectPaperV2AccountState = typeof paperV2AccountState.$inferSelect;

export const paperReadyTrades = pgTable("paper_ready_trades", {
  id: serial("id").primaryKey(),
  visibleId: text("visible_id").notNull(),
  timestamp: bigint("timestamp", { mode: "number" }).notNull(),
  symbol: text("symbol").notNull(),
  action: text("action").notNull(),
  price: real("price").notNull(),
  qty: real("qty").notNull(),
  notional: real("notional").notNull(),
  fee: real("fee").notNull(),
  pnl: real("pnl"),
  reason: text("reason").notNull(),
});

export const paperReadyPositions = pgTable("paper_ready_positions", {
  id: serial("id").primaryKey(),
  visibleId: text("visible_id").notNull(),
  symbol: text("symbol").notNull().unique(),
  side: text("side").notNull(),
  entryPrice: real("entry_price").notNull(),
  markPrice: real("mark_price").notNull(),
  qty: real("qty").notNull(),
  notional: real("notional").notNull(),
  leverage: integer("leverage").notNull(),
  unrealizedPnl: real("unrealized_pnl").notNull(),
  unrealizedPnlPercent: real("unrealized_pnl_percent").notNull(),
  stopLossPrice: real("stop_loss_price").notNull(),
  takeProfitPrice: real("take_profit_price").notNull(),
  openedAt: bigint("opened_at", { mode: "number" }).notNull(),
  signalReason: text("signal_reason").notNull(),
});

export const paperReadyAccountState = pgTable("paper_ready_account_state", {
  id: serial("id").primaryKey(),
  cash: real("cash").notNull(),
  realizedPnl: real("realized_pnl").notNull(),
  winningTrades: integer("winning_trades").notNull(),
  totalClosedTrades: integer("total_closed_trades").notNull(),
  isPaused: boolean("is_paused").notNull(),
  tradeCounter: integer("trade_counter").notNull(),
});

export const insertPaperReadyTradeSchema = createInsertSchema(paperReadyTrades).omit({ id: true });
export const insertPaperReadyPositionSchema = createInsertSchema(paperReadyPositions).omit({ id: true });
export const insertPaperReadyAccountStateSchema = createInsertSchema(paperReadyAccountState).omit({ id: true });

export type InsertPaperReadyTrade = z.infer<typeof insertPaperReadyTradeSchema>;
export type InsertPaperReadyPosition = z.infer<typeof insertPaperReadyPositionSchema>;
export type InsertPaperReadyAccountState = z.infer<typeof insertPaperReadyAccountStateSchema>;

export interface PaperReadyPosition {
  id: string;
  symbol: string;
  side: "LONG";
  entryPrice: number;
  markPrice: number;
  qty: number;
  notional: number;
  leverage: number;
  marginUsed: number;
  unrealizedPnl: number;
  unrealizedPnlPercent: number;
  stopLossPrice: number;
  takeProfitPrice: number;
  openedAt: number;
  signalReason: string;
}

export interface PaperReadyTrade {
  id: string;
  timestamp: number;
  symbol: string;
  action: "OPEN_AUTO_READY" | "CLOSE_TP" | "CLOSE_SL" | "CLOSE_RUNNER" | "CLOSE_RED";
  price: number;
  qty: number;
  notional: number;
  fee: number;
  pnl: number | null;
  reason: string;
}

export interface PaperReadyState {
  equity: number;
  cash: number;
  unrealizedPnl: number;
  realizedPnl: number;
  totalFees: number;
  positions: PaperReadyPosition[];
  trades: PaperReadyTrade[];
  isPaused: boolean;
  winRate: number;
  totalTrades: number;
  winningTrades: number;
  params: {
    initialCapital: number;
    capitalPerTrade: number;
    leverage: number;
    maxPositions: number;
    slPct: number;
    tpPct: number;
  };
}

export type BiRegime = "TREND_UP" | "TREND_DOWN" | "RANGE" | "PARABOLIC_UP" | "PARABOLIC_DOWN";
export type BiSide = "LONG" | "SHORT";
export type BiEntryMode = "PRE_PUMP_CONFIRM" | "CONTINUATION_RETEST" | "PEAK_FAIL" | "EMA20_BREAKDOWN_RETEST";

export interface BiRegimeInfo {
  regime: BiRegime;
  reasons: string[];
}

export interface BiExitPlanState {
  tp1Done: boolean;
  tp2Done: boolean;
  stallDone: boolean;
  runnerMode: boolean;
  peakHigh: number;
  demandLow: number;
  stallCount: number;
  lastActionCandleTime: number;
  ema10: number;
  ema20: number;
  // SHORT-specific fields
  openCandleTime?: number;
  structureStop?: number;
  barsHeld?: number;
  originalQty?: number;
}

export const paperBiTrades = pgTable("paper_bi_trades", {
  id: serial("id").primaryKey(),
  visibleId: text("visible_id").notNull(),
  timestamp: bigint("timestamp", { mode: "number" }).notNull(),
  symbol: text("symbol").notNull(),
  side: text("side").notNull(),
  action: text("action").notNull(),
  price: real("price").notNull(),
  qty: real("qty").notNull(),
  notional: real("notional").notNull(),
  fee: real("fee").notNull(),
  pnl: real("pnl"),
  reason: text("reason").notNull(),
});

export const paperBiPositions = pgTable("paper_bi_positions", {
  id: serial("id").primaryKey(),
  visibleId: text("visible_id").notNull(),
  symbol: text("symbol").notNull().unique(),
  side: text("side").notNull(),
  entryPrice: real("entry_price").notNull(),
  markPrice: real("mark_price").notNull(),
  qty: real("qty").notNull(),
  qtyRemaining: real("qty_remaining").notNull(),
  notional: real("notional").notNull(),
  leverage: integer("leverage").notNull(),
  marginUsed: real("margin_used").notNull(),
  unrealizedPnl: real("unrealized_pnl").notNull(),
  unrealizedPnlPercent: real("unrealized_pnl_percent").notNull(),
  stopLossPrice: real("stop_loss_price").notNull(),
  openedAt: bigint("opened_at", { mode: "number" }).notNull(),
  signalReason: text("signal_reason").notNull(),
  entryMode: text("entry_mode").notNull(),
  exitPlan: jsonb("exit_plan").notNull(),
});

export const paperBiAccountState = pgTable("paper_bi_account_state", {
  id: serial("id").primaryKey(),
  cash: real("cash").notNull(),
  realizedPnl: real("realized_pnl").notNull(),
  totalFees: real("total_fees").notNull(),
  winningTrades: integer("winning_trades").notNull(),
  totalClosedTrades: integer("total_closed_trades").notNull(),
  isPaused: boolean("is_paused").notNull(),
  tradeCounter: integer("trade_counter").notNull(),
});

export const insertPaperBiTradeSchema = createInsertSchema(paperBiTrades).omit({ id: true });
export const insertPaperBiPositionSchema = createInsertSchema(paperBiPositions).omit({ id: true });
export const insertPaperBiAccountStateSchema = createInsertSchema(paperBiAccountState).omit({ id: true });

export type InsertPaperBiTrade = z.infer<typeof insertPaperBiTradeSchema>;
export type InsertPaperBiPosition = z.infer<typeof insertPaperBiPositionSchema>;
export type InsertPaperBiAccountState = z.infer<typeof insertPaperBiAccountStateSchema>;

export interface PaperBiPosition {
  id: string;
  symbol: string;
  side: BiSide;
  entryPrice: number;
  markPrice: number;
  qty: number;
  qtyRemaining: number;
  notional: number;
  leverage: number;
  marginUsed: number;
  unrealizedPnl: number;
  unrealizedPnlPercent: number;
  stopLossPrice: number;
  openedAt: number;
  signalReason: string;
  entryMode: BiEntryMode;
  exitPlan: BiExitPlanState;
}

export interface PaperBiTrade {
  id: string;
  timestamp: number;
  symbol: string;
  side: BiSide;
  action: string;
  price: number;
  qty: number;
  notional: number;
  fee: number;
  pnl: number | null;
  reason: string;
}

export interface PaperBiState {
  equity: number;
  cash: number;
  unrealizedPnl: number;
  realizedPnl: number;
  totalFees: number;
  positions: PaperBiPosition[];
  trades: PaperBiTrade[];
  isPaused: boolean;
  winRate: number;
  totalTrades: number;
  winningTrades: number;
  regimes: Map<string, BiRegimeInfo> | Record<string, BiRegimeInfo>;
  params: {
    initialCapital: number;
    marginPerTrade: number;
    leverage: number;
    maxPositions: number;
    stopLossPct: number;
  };
}

// ==================== SHORT LAB TYPES ====================
export type ShortLabSlMode = "STRUCTURE" | "FIXED_PCT";
export type ShortLabEntryMode = "S1_PEAK_REJECT" | "S2_BREAKDOWN_RETEST";

export interface ShortLabSettings {
  initialEquityUSDT: number;
  marginPerTradeUSDT: number;
  leverage: number;
  maxOpenPositions: number;
  feeRate: number;
  slMode: ShortLabSlMode;
  stopLossPct: number;
  cooldownMs: number;
  maxDownDist20Entry: number;
  maxDownDist20S1: number;
  enableS1: boolean;
  enableS2: boolean;
  enableTimeStop: boolean;
  peakZoneBuffer: number;
  rejectWickBody: number;
  rsiRejectLevel: number;
  shortRetestBand: number;
  timeStopBars: number;
  stopBuffer: number;
  demandZoneBuffer: number;
}

export interface ShortLabExitPlan {
  tp1Done: boolean;
  tp2Done: boolean;
  stallDone?: boolean;
  runnerMode: boolean;
  demandLow: number;
  structureStop: number;
  openCandleTime: number;
  barsHeld: number;
  originalQty: number;
  lastActionCandleTime: number;
  lastRunnerCandleTime?: number;
  ema10: number;
  ema20: number;
}

export const shortLabTrades = pgTable("shortlab_trades", {
  id: serial("id").primaryKey(),
  visibleId: text("visible_id").notNull(),
  timestamp: bigint("timestamp", { mode: "number" }).notNull(),
  symbol: text("symbol").notNull(),
  action: text("action").notNull(),
  price: real("price").notNull(),
  qty: real("qty").notNull(),
  notional: real("notional").notNull(),
  fee: real("fee").notNull(),
  pnl: real("pnl"),
  reason: text("reason").notNull(),
});

export const shortLabPositions = pgTable("shortlab_positions", {
  id: serial("id").primaryKey(),
  visibleId: text("visible_id").notNull(),
  symbol: text("symbol").notNull().unique(),
  entryPrice: real("entry_price").notNull(),
  markPrice: real("mark_price").notNull(),
  qty: real("qty").notNull(),
  qtyRemaining: real("qty_remaining").notNull(),
  notional: real("notional").notNull(),
  leverage: integer("leverage").notNull(),
  marginUsed: real("margin_used").notNull(),
  unrealizedPnl: real("unrealized_pnl").notNull(),
  unrealizedPnlPercent: real("unrealized_pnl_percent").notNull(),
  stopLossPrice: real("stop_loss_price").notNull(),
  openedAt: bigint("opened_at", { mode: "number" }).notNull(),
  signalReason: text("signal_reason").notNull(),
  entryMode: text("entry_mode").notNull(),
  exitPlan: jsonb("exit_plan").notNull(),
});

export const shortLabAccountState = pgTable("shortlab_account_state", {
  id: serial("id").primaryKey(),
  cash: real("cash").notNull(),
  realizedPnl: real("realized_pnl").notNull(),
  totalFees: real("total_fees").notNull(),
  winningTrades: integer("winning_trades").notNull(),
  totalClosedTrades: integer("total_closed_trades").notNull(),
  isPaused: boolean("is_paused").notNull(),
  tradeCounter: integer("trade_counter").notNull(),
  settings: jsonb("settings"),
});

export const insertShortLabTradeSchema = createInsertSchema(shortLabTrades).omit({ id: true });
export const insertShortLabPositionSchema = createInsertSchema(shortLabPositions).omit({ id: true });
export const insertShortLabAccountStateSchema = createInsertSchema(shortLabAccountState).omit({ id: true });

export type InsertShortLabTrade = z.infer<typeof insertShortLabTradeSchema>;
export type InsertShortLabPosition = z.infer<typeof insertShortLabPositionSchema>;
export type InsertShortLabAccountState = z.infer<typeof insertShortLabAccountStateSchema>;

export interface ShortLabExitFlags {
  didSTOP?: boolean;
  didTP1?: boolean;
  didTP2?: boolean;
  didRUNNER?: boolean;
  didSTALL?: boolean;
  didTIME?: boolean;
}

export interface ShortLabPosition {
  id: string;
  symbol: string;
  entryPrice: number;
  markPrice: number;
  qty: number;
  qtyRemaining: number;
  notional: number;
  leverage: number;
  marginUsed: number;
  unrealizedPnl: number;
  unrealizedPnlPercent: number;
  stopLossPrice: number;
  openedAt: number;
  closedAt?: number;
  signalReason: string;
  entryMode: ShortLabEntryMode;
  exitPlan: ShortLabExitPlan;
  status?: "OPEN" | "CLOSING" | "CLOSED";
  exitFlags?: ShortLabExitFlags;
}

export interface ShortLabTrade {
  id: string;
  timestamp: number;
  symbol: string;
  action: string;
  price: number;
  qty: number;
  notional: number;
  fee: number;
  pnl: number | null;
  reason: string;
}

export interface ShortLabState {
  equity: number;
  cash: number;
  unrealizedPnl: number;
  realizedPnl: number;
  totalFees: number;
  positions: ShortLabPosition[];
  trades: ShortLabTrade[];
  isPaused: boolean;
  autoEnabled: boolean;
  winRate: number;
  totalTrades: number;
  winningTrades: number;
  settings: ShortLabSettings;
  regimes: Record<string, BiRegimeInfo>;
}

// Daily P&L Dashboard types
export interface EquitySnapshot {
  t: number;
  equity: number;
  cash: number;
  unrealizedPnl: number;
  realizedPnl: number;
  fees: number;
  grossNotional: number;
}

export interface DailyAccountInfo {
  id: string;
  equity: number;
  cash: number;
  unrealized: number;
  realized: number;
  fees: number;
  autoEnabled: boolean;
}

export interface DailyStats {
  startEquity: number;
  endEquity: number;
  pnlRealized: number;
  pnlUnrealized: number;
  fees: number;
  returnPct: number;
  drawdownNowPct: number;
  drawdownMaxPct: number;
  grossNotional: number;
  netExposure: number;
  leverageUsed: number;
  concentrationTop1Pct: number;
  concentrationTop3Pct: number;
  tradesCount: number;
  winRate: number;
  profitFactor: number;
  avgWin: number;
  avgLoss: number;
  feesRatio: number;
  consecutiveLosses: number;
  topWinners: { symbol: string; pnl: number }[];
  topLosers: { symbol: string; pnl: number }[];
}

export interface DailyPosition {
  symbol: string;
  side: string;
  entry: number;
  mark: number;
  notional: number;
  marginUsed: number;
  leverage: number;
  uPnl: number;
  stopLoss?: number;
  takeProfit?: number;
  signalReason?: string;
  entryMode?: string;
  regime?: string;
}

export interface DailyState {
  dayKey: string;
  timezone: string;
  account: DailyAccountInfo;
  today: DailyStats;
  equityCurve: EquitySnapshot[];
  positions: DailyPosition[];
  trades: Trade[];
}

// Equity snapshots table
export const equitySnapshots = pgTable("equity_snapshots", {
  id: serial("id").primaryKey(),
  account: text("account").notNull(),
  timestamp: bigint("timestamp", { mode: "number" }).notNull(),
  dayKey: text("day_key").notNull(),
  equity: real("equity").notNull(),
  cash: real("cash").notNull(),
  unrealizedPnl: real("unrealized_pnl").notNull(),
  realizedPnl: real("realized_pnl").notNull(),
  fees: real("fees").notNull(),
  grossNotional: real("gross_notional").notNull(),
});

export const insertEquitySnapshotSchema = createInsertSchema(equitySnapshots).omit({ id: true });
export type InsertEquitySnapshot = z.infer<typeof insertEquitySnapshotSchema>;

// ============ Optimizer Types ============

export type OptimizerSide = "LONG" | "SHORT";
export type OptimizerJobStatus = "pending" | "running" | "completed" | "failed";
export type OptimizerStage = "fetching_symbols" | "fetching_klines" | "running_backtest" | "scoring" | "done" | "error";
export type PositionSizingMode = "RISK_PCT" | "FIXED_MARGIN";

export interface AccountConfig {
  initialEquityUSDT: number;
  leverage: number;
  positionSizingMode: PositionSizingMode;
  riskPerTrade: number;
  marginPerTradeUSDT: number;
  maxMarginUsePct: number;
  maxOpenPositions: number;
}

export interface BacktestTradeRecord {
  symbol: string;
  side: "LONG" | "SHORT";
  openedAt: number;
  closedAt: number;
  entryPrice: number;
  exitPrice: number;
  qty: number;
  notional: number;
  marginUsed: number;
  leverage: number;
  pnlRealized: number;
  fees: number;
  reasonEntry: string;
  reasonExit: string;
}

export interface LongParamsRange {
  entryMaxRSI: [number, number];
  entryMaxDist20: [number, number];
  volMultiplier: [number, number];
  rangeMax: [number, number];
  squeezeRatio: [number, number];
  peakZoneBuffer: [number, number];
  emaRetestBand: [number, number];
  stallBars: [number, number];
  stallExitPct: [number, number];
  runnerConfirmBars: [number, number];
}

export interface ShortParamsRange {
  minRSIToShort: [number, number];
  maxDownDist20Entry: [number, number];
  cooldownMs: [number, number];
  timeStopBars: [number, number];
  hardExitAboveEma20: boolean;
  tp1Pct: [number, number];
  tp2Pct: [number, number];
  wickBodyRatio: [number, number];
  breakdownVolMultiplier: [number, number];
}

export interface LongParams {
  entryMaxRSI: number;
  entryMaxDist20: number;
  volMultiplier: number;
  rangeMax: number;
  squeezeRatio: number;
  peakZoneBuffer: number;
  emaRetestBand: number;
  stallBars: number;
  stallExitPct: number;
  runnerConfirmBars: number;
}

export interface ShortParams {
  minRSIToShort: number;
  maxDownDist20Entry: number;
  cooldownMs: number;
  timeStopBars: number;
  hardExitAboveEma20: boolean;
  tp1Pct: number;
  tp2Pct: number;
  runnerPct: number;
  wickBodyRatio: number;
  breakdownVolMultiplier: number;
}

export interface WalkForwardConfig {
  trainDays: number;
  testDays: number;
  stepDays: number;
}

export interface BacktestMetrics {
  returnPct: number;
  maxDDPct: number;
  trades: number;
  winRate: number;
  profitFactor: number;
  feesRatio: number;
  score: number;
}

export interface OptimizerResult {
  rank: number;
  params: LongParams | ShortParams;
  metrics: BacktestMetrics;
  windowScores: number[];
  diagnostics?: string;
}

export interface SymbolDiagnostics {
  symbol: string;
  barsCount: number;
  signalCount: number;
  tradeCount: number;
  skippedReason?: string;
  error?: string;
}

export interface OptimizerDiagnostics {
  symbolStats: SymbolDiagnostics[];
  totalSymbols: number;
  symbolsWithBars: number;
  symbolsSkipped: number;
  totalBars: number;
  totalSignals: number;
  totalTrades: number;
  dataSource: "LIVE" | "FALLBACK" | "TESTNET";
  baseUrl: string;
  reasonSummary: Record<string, number>;
}

export interface OptimizerJobRequest {
  side: OptimizerSide;
  days: number;
  topK: number;
  interval: string;
  numCandidates: number;
  walkforward: WalkForwardConfig;
  includeFunding: boolean;
  accountConfig?: AccountConfig;
}

export interface OptimizerProgress {
  jobId: string;
  progress: number;
  stage: OptimizerStage;
  log: string;
  partialResults?: OptimizerResult[];
}

export interface OptimizerJobState {
  jobId: string;
  status: OptimizerJobStatus;
  side: OptimizerSide;
  request: OptimizerJobRequest;
  progress: number;
  stage: OptimizerStage;
  logs: string[];
  symbols: string[];
  results: OptimizerResult[];
  startedAt: number;
  completedAt?: number;
  error?: string;
  diagnostics?: OptimizerDiagnostics;
}

export interface OptimizerWinner {
  params: LongParams | ShortParams;
  metrics: BacktestMetrics;
  adoptedAt: number;
}

export interface OptimizerPreset {
  name: string;
  side: OptimizerSide;
  params: LongParams | ShortParams;
  metrics: BacktestMetrics;
  createdAt: number;
}

export interface IntelOptimizerSettings {
  longWinner?: OptimizerWinner;
  shortWinner?: OptimizerWinner;
  presets: OptimizerPreset[];
}

export const accountConfigSchema = z.object({
  initialEquityUSDT: z.number().min(100).max(100000).default(1000),
  leverage: z.number().min(1).max(20).default(3),
  positionSizingMode: z.enum(["RISK_PCT", "FIXED_MARGIN"]).default("RISK_PCT"),
  riskPerTrade: z.number().min(0.5).max(2.5).default(1.0),
  marginPerTradeUSDT: z.number().min(50).max(500).default(100),
  maxMarginUsePct: z.number().min(0.5).max(1.0).default(0.9),
  maxOpenPositions: z.number().min(1).max(5).default(1),
});

export const optimizerJobRequestSchema = z.object({
  side: z.enum(["LONG", "SHORT"]),
  days: z.number().min(7).max(180).default(60),
  topK: z.number().min(5).max(50).default(30),
  interval: z.literal("30m").default("30m"),
  numCandidates: z.number().min(10).max(200).default(80),
  walkforward: z.object({
    trainDays: z.number().min(7).max(90).default(30),
    testDays: z.number().min(3).max(30).default(7),
    stepDays: z.number().min(1).max(14).default(7),
  }),
  includeFunding: z.boolean().default(false),
  accountConfig: accountConfigSchema.optional(),
});

export const optimizerAdoptSchema = z.object({
  side: z.enum(["LONG", "SHORT"]),
  params: z.record(z.unknown()),
  metrics: z.object({
    returnPct: z.number(),
    maxDDPct: z.number(),
    trades: z.number(),
    winRate: z.number(),
    profitFactor: z.number(),
    feesRatio: z.number(),
    score: z.number(),
  }),
  presetName: z.string().optional(),
});

// ==================== OPTIMIZER PRO TYPES ====================
export type PriceMode = "NEXT_OPEN" | "MARK_PRICE";

export interface CostModel {
  feeRate: number;           // maker/taker fee rate (e.g., 0.0004)
  slippageBase: number;      // base slippage in bps (e.g., 2)
  slippageK: number;         // dynamic factor: slippage = base + k * ATR/price
  includeFunding: boolean;   // whether to include funding rate impact
  fundingMode: "HISTORICAL" | "APPROXIMATE"; // historical = real data, approximate = current rate prorated
}

export interface ProCostBreakdown {
  totalFeeCost: number;
  totalSlippageCost: number;
  totalFundingCost: number;
  avgSlippageBps: number;
  fundingEventsCount: number;
  netCostPct: number;        // total costs as % of starting equity
}

export interface ValidationReport {
  passed: boolean;
  minTrades: { required: number; actual: number; passed: boolean };
  maxDrawdown: { required: number; actual: number; passed: boolean };
  minWinRate: { required: number; actual: number; passed: boolean };
  minScore: { required: number; actual: number; passed: boolean };
  maxFeesRatio: { required: number; actual: number; passed: boolean };
  stabilityAcrossWindows: { required: number; actual: number; passed: boolean };
  overfitRatio: { required: number; actual: number; passed: boolean };
  warnings: string[];
  recommendation: "DEPLOY" | "REVIEW" | "REJECT";
}

export interface StrategyPackage {
  id: string;
  side: OptimizerSide;
  symbolSet: string[];
  params: LongParams | ShortParams;
  costModel: CostModel;
  validationReport: ValidationReport;
  metrics: ProBacktestMetrics;
  createdAt: number;
  deployedAt?: number;
  status: "PENDING" | "DEPLOYED" | "REJECTED";
}

export interface ProBacktestMetrics extends BacktestMetrics {
  grossReturnPct: number;      // before costs
  netReturnPct: number;        // after costs
  costBreakdown: ProCostBreakdown;
  avgHoldingBars: number;
  maxConsecutiveLosses: number;
  sharpeRatio: number;
  sortino: number;
  tradesPerDay: number;
}

export interface DataQualityReport {
  missingBars: number;
  timeAlignmentErrors: number;
  priceMode: PriceMode;
  dataSource: "LIVE" | "TESTNET";
  symbolsCovered: number;
  barsProcessed: number;
  fundingRatesAvailable: boolean;
  warnings: string[];
}

export interface OptimizerProStats {
  cacheHits: number;
  diskHits: number;
  apiFetches: number;
  retries429: number;
  avgFetchTimeMs: number;
  workersUsed: number;
  totalTimeMs: number;
  candidatesProcessed: number;
  symbolsProcessed: number;
}

export interface OptimizerProJobRequest {
  side: OptimizerSide;
  days: number;
  topK: number;
  interval: string;
  numCandidates: number;
  walkforward: WalkForwardConfig;
  priceMode: PriceMode;
  costModel: CostModel;
  thresholds: ValidationThresholds;
  accountConfig?: AccountConfig;
}

export interface ValidationThresholds {
  minTrades: number;
  maxDrawdownPct: number;
  minWinRate: number;
  minScore: number;
  maxFeesRatio: number;
  minStability: number;      // std dev of window scores
  maxOverfitRatio: number;   // train vs test performance ratio
}

export interface HardGuardResult {
  ok: boolean;
  reasons: string[];
  ruleViolations: string[];
}

export interface OptimizerProResult {
  rank: number;
  params: LongParams | ShortParams;
  metrics: ProBacktestMetrics;
  windowScores: number[];
  validationReport: ValidationReport;
  costBreakdown: ProCostBreakdown;
  diagnostics?: string;
  hardGuard?: HardGuardResult;
}

export interface OptimizerProProgress {
  jobId: string;
  progress: number;
  stage: OptimizerStage;
  log: string;
  stats?: OptimizerProStats;
  partialResults?: OptimizerProResult[];
}

export interface HardGuardStats {
  okCount: number;
  flaggedCount: number;
  reasonTopN: Record<string, number>;
}

export interface OptimizerProJobState {
  jobId: string;
  status: OptimizerJobStatus;
  side: OptimizerSide;
  request: OptimizerProJobRequest;
  progress: number;
  stage: OptimizerStage;
  logs: string[];
  symbols: string[];
  results: OptimizerProResult[];
  flaggedResults?: OptimizerProResult[];
  hardGuardStats?: HardGuardStats;
  strategyPackage?: StrategyPackage;
  startedAt: number;
  completedAt?: number;
  error?: string;
  dataQuality?: DataQualityReport;
  stats?: OptimizerProStats;
}

export const costModelSchema = z.object({
  feeRate: z.number().min(0).max(0.01).default(0.0004),
  slippageBase: z.number().min(0).max(20).default(2),
  slippageK: z.number().min(0).max(5).default(0.5),
  includeFunding: z.boolean().default(false),
  fundingMode: z.enum(["HISTORICAL", "APPROXIMATE"]).default("APPROXIMATE"),
});

export const validationThresholdsSchema = z.object({
  minTrades: z.number().min(1).max(100).default(10),
  maxDrawdownPct: z.number().min(5).max(50).default(20),
  minWinRate: z.number().min(0.3).max(0.8).default(0.45),
  minScore: z.number().min(-10).max(50).default(5),
  maxFeesRatio: z.number().min(0.05).max(0.5).default(0.15),
  minStability: z.number().min(0).max(5).default(2),
  maxOverfitRatio: z.number().min(1).max(5).default(2),
});

export const optimizerProJobRequestSchema = z.object({
  side: z.enum(["LONG", "SHORT"]),
  days: z.number().min(7).max(180).default(60),
  topK: z.number().min(5).max(50).default(20),
  interval: z.literal("30m").default("30m"),
  numCandidates: z.number().min(10).max(200).default(40),
  walkforward: z.object({
    trainDays: z.number().min(7).max(90).default(30),
    testDays: z.number().min(3).max(30).default(7),
    stepDays: z.number().min(1).max(14).default(7),
  }),
  priceMode: z.enum(["NEXT_OPEN", "MARK_PRICE"]).default("NEXT_OPEN"),
  costModel: costModelSchema,
  thresholds: validationThresholdsSchema,
  accountConfig: accountConfigSchema.optional(),
});
