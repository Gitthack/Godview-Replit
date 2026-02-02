import { db } from "./db";
import { equitySnapshots, type InsertEquitySnapshot, type DailyState, type DailyStats, type EquitySnapshot, type DailyPosition, type Trade } from "@shared/schema";
import { eq, and, gte, lte, desc } from "drizzle-orm";
import { paperEngine } from "./paper";
import { paperReadyEngine } from "./paper-ready";
import { paperBiEngine } from "./paper-bi";
import { shortLabEngine } from "./shortlab";

const TIMEZONE = "Asia/Kuala_Lumpur";
const SNAPSHOT_INTERVAL_MS = 30000;

let snapshotInterval: NodeJS.Timeout | null = null;

function getDayKey(date: Date = new Date()): string {
  const formatter = new Intl.DateTimeFormat("en-CA", {
    timeZone: TIMEZONE,
    year: "numeric",
    month: "2-digit",
    day: "2-digit",
  });
  return formatter.format(date);
}

function getDayBounds(dayKey: string): { start: number; end: number } {
  const [year, month, day] = dayKey.split("-").map(Number);
  const startDate = new Date(`${dayKey}T00:00:00+08:00`);
  const endDate = new Date(`${dayKey}T23:59:59.999+08:00`);
  return {
    start: startDate.getTime(),
    end: endDate.getTime(),
  };
}

async function recordSnapshot(account: string): Promise<void> {
  const now = Date.now();
  const dayKey = getDayKey();
  
  let state: { equity: number; cash: number; unrealizedPnl: number; realizedPnl: number; positions: any[]; trades: any[] };
  let totalFees = 0;
  let grossNotional = 0;

  try {
    switch (account) {
      case "paper":
        const paperState = paperEngine.getState();
        state = {
          equity: paperState.equity,
          cash: paperState.cash,
          unrealizedPnl: paperState.unrealizedPnl,
          realizedPnl: paperState.realizedPnl,
          positions: paperState.positions,
          trades: paperState.trades,
        };
        totalFees = paperState.trades.reduce((sum, t) => sum + t.fee, 0);
        grossNotional = paperState.positions.reduce((sum, p) => sum + Math.abs(p.notional), 0);
        break;

      case "ready":
        const readyState = paperReadyEngine.getState();
        state = {
          equity: readyState.equity,
          cash: readyState.cash,
          unrealizedPnl: readyState.unrealizedPnl,
          realizedPnl: readyState.realizedPnl,
          positions: readyState.positions,
          trades: readyState.trades,
        };
        totalFees = readyState.totalFees;
        grossNotional = readyState.positions.reduce((sum, p) => sum + Math.abs(p.notional), 0);
        break;

      case "bi":
        const biState = paperBiEngine.getState();
        state = {
          equity: biState.equity,
          cash: biState.cash,
          unrealizedPnl: biState.unrealizedPnl,
          realizedPnl: biState.realizedPnl,
          positions: biState.positions,
          trades: biState.trades,
        };
        totalFees = biState.totalFees;
        grossNotional = biState.positions.reduce((sum, p) => sum + Math.abs(p.notional), 0);
        break;

      case "shortlab":
        const shortState = shortLabEngine.getState();
        state = {
          equity: shortState.equity,
          cash: shortState.cash,
          unrealizedPnl: shortState.unrealizedPnl,
          realizedPnl: shortState.realizedPnl,
          positions: shortState.positions,
          trades: shortState.trades,
        };
        totalFees = shortState.totalFees;
        grossNotional = shortState.positions.reduce((sum, p) => sum + Math.abs(p.notional), 0);
        break;

      default:
        return;
    }

    const snapshot: InsertEquitySnapshot = {
      account,
      timestamp: now,
      dayKey,
      equity: state.equity,
      cash: state.cash,
      unrealizedPnl: state.unrealizedPnl,
      realizedPnl: state.realizedPnl,
      fees: totalFees,
      grossNotional,
    };

    await db.insert(equitySnapshots).values(snapshot);
  } catch (error) {
    console.error(`[DAILY] Error recording snapshot for ${account}:`, error);
  }
}

export function startSnapshotRecording(): void {
  if (snapshotInterval) return;

  console.log("[DAILY] Starting equity snapshot recording (every 30s)");
  
  snapshotInterval = setInterval(async () => {
    await Promise.all([
      recordSnapshot("paper"),
      recordSnapshot("ready"),
      recordSnapshot("bi"),
      recordSnapshot("shortlab"),
    ]);
  }, SNAPSHOT_INTERVAL_MS);

  Promise.all([
    recordSnapshot("paper"),
    recordSnapshot("ready"),
    recordSnapshot("bi"),
    recordSnapshot("shortlab"),
  ]).catch(err => console.error("[DAILY] Initial snapshot error:", err));
}

export function stopSnapshotRecording(): void {
  if (snapshotInterval) {
    clearInterval(snapshotInterval);
    snapshotInterval = null;
  }
}

export async function getRecentDays(limit: number = 14): Promise<string[]> {
  const days: string[] = [];
  const now = new Date();
  
  for (let i = 0; i < limit; i++) {
    const date = new Date(now.getTime() - i * 24 * 60 * 60 * 1000);
    days.push(getDayKey(date));
  }
  
  return days;
}

export async function getDailyState(account: string, dayKey?: string): Promise<DailyState> {
  const targetDay = dayKey || getDayKey();
  const { start, end } = getDayBounds(targetDay);
  
  let engine: any;
  let accountId: string;
  let initialCapital: number;
  
  switch (account) {
    case "paper":
      engine = paperEngine;
      accountId = "InTeL";
      initialCapital = 10000;
      break;
    case "ready":
      engine = paperReadyEngine;
      accountId = "Paper Ready";
      initialCapital = 1000;
      break;
    case "bi":
      engine = paperBiEngine;
      accountId = "Paper Bi";
      initialCapital = 1000;
      break;
    case "shortlab":
      engine = shortLabEngine;
      accountId = "Short Lab";
      initialCapital = 1000;
      break;
    default:
      throw new Error(`Unknown account: ${account}`);
  }

  const currentState = engine.getState();
  
  const snapshots = await db
    .select()
    .from(equitySnapshots)
    .where(
      and(
        eq(equitySnapshots.account, account),
        eq(equitySnapshots.dayKey, targetDay)
      )
    )
    .orderBy(equitySnapshots.timestamp);

  const allTrades: Trade[] = currentState.trades || [];
  const todayTrades = allTrades.filter((t: Trade) => 
    t.timestamp >= start && t.timestamp <= end
  ).slice(0, 200);

  const closedTrades = todayTrades.filter((t: Trade) => 
    t.action.includes("CLOSE") && t.pnl !== null
  );

  const wins = closedTrades.filter((t: Trade) => (t.pnl ?? 0) > 0);
  const losses = closedTrades.filter((t: Trade) => (t.pnl ?? 0) < 0);

  const totalWin = wins.reduce((sum, t) => sum + (t.pnl ?? 0), 0);
  const totalLoss = Math.abs(losses.reduce((sum, t) => sum + (t.pnl ?? 0), 0));
  const todayFees = todayTrades.reduce((sum, t) => sum + t.fee, 0);
  const todayRealized = closedTrades.reduce((sum, t) => sum + (t.pnl ?? 0), 0);

  const startEquity = snapshots.length > 0 ? snapshots[0].equity : initialCapital;
  const endEquity = currentState.equity;
  const returnPct = startEquity > 0 ? ((endEquity - startEquity) / startEquity) * 100 : 0;

  let maxEquity = startEquity;
  let maxDrawdownPct = 0;
  for (const snap of snapshots) {
    if (snap.equity > maxEquity) maxEquity = snap.equity;
    const dd = maxEquity > 0 ? ((maxEquity - snap.equity) / maxEquity) * 100 : 0;
    if (dd > maxDrawdownPct) maxDrawdownPct = dd;
  }
  const currentDrawdown = maxEquity > 0 ? ((maxEquity - endEquity) / maxEquity) * 100 : 0;

  const positions = currentState.positions || [];
  const grossNotional = positions.reduce((sum: number, p: any) => sum + Math.abs(p.notional), 0);
  
  let longNotional = 0;
  let shortNotional = 0;
  for (const p of positions) {
    if (p.side === "LONG") longNotional += p.notional;
    else shortNotional += p.notional;
  }
  const netExposure = longNotional - shortNotional;
  const leverageUsed = endEquity > 0 ? grossNotional / endEquity : 0;

  const sortedByNotional = [...positions].sort((a: any, b: any) => Math.abs(b.notional) - Math.abs(a.notional));
  const top1Notional = sortedByNotional[0]?.notional || 0;
  const top3Notional = sortedByNotional.slice(0, 3).reduce((sum: number, p: any) => sum + Math.abs(p.notional), 0);
  const concentrationTop1Pct = grossNotional > 0 ? (Math.abs(top1Notional) / grossNotional) * 100 : 0;
  const concentrationTop3Pct = grossNotional > 0 ? (top3Notional / grossNotional) * 100 : 0;

  const winRate = closedTrades.length > 0 ? wins.length / closedTrades.length : 0;
  const profitFactor = totalLoss > 0 ? totalWin / totalLoss : (totalWin > 0 ? Infinity : 0);
  const avgWin = wins.length > 0 ? totalWin / wins.length : 0;
  const avgLoss = losses.length > 0 ? totalLoss / losses.length : 0;
  const feesRatio = (Math.abs(todayRealized) + Math.abs(currentState.unrealizedPnl) + 1) > 0 
    ? todayFees / (Math.abs(todayRealized) + Math.abs(currentState.unrealizedPnl) + 1) 
    : 0;

  let consecutiveLosses = 0;
  let currentStreak = 0;
  for (const t of closedTrades.reverse()) {
    if ((t.pnl ?? 0) < 0) {
      currentStreak++;
      if (currentStreak > consecutiveLosses) consecutiveLosses = currentStreak;
    } else {
      currentStreak = 0;
    }
  }

  const pnlBySymbol: Record<string, number> = {};
  for (const t of closedTrades) {
    pnlBySymbol[t.symbol] = (pnlBySymbol[t.symbol] || 0) + (t.pnl ?? 0);
  }
  for (const p of positions) {
    pnlBySymbol[p.symbol] = (pnlBySymbol[p.symbol] || 0) + p.unrealizedPnl;
  }

  const symbolPnls = Object.entries(pnlBySymbol).map(([symbol, pnl]) => ({ symbol, pnl }));
  const topWinners = symbolPnls.filter(s => s.pnl > 0).sort((a, b) => b.pnl - a.pnl).slice(0, 3);
  const topLosers = symbolPnls.filter(s => s.pnl < 0).sort((a, b) => a.pnl - b.pnl).slice(0, 3);

  const dailyPositions: DailyPosition[] = positions.map((p: any) => ({
    symbol: p.symbol,
    side: p.side,
    entry: p.entryPrice,
    mark: p.markPrice,
    notional: p.notional,
    marginUsed: p.notional / (p.leverage || 1),
    leverage: p.leverage || 1,
    uPnl: p.unrealizedPnl,
  }));

  const equityCurve: EquitySnapshot[] = snapshots.map(s => ({
    t: s.timestamp,
    equity: s.equity,
    cash: s.cash,
    unrealizedPnl: s.unrealizedPnl,
    realizedPnl: s.realizedPnl,
    fees: s.fees,
    grossNotional: s.grossNotional,
  }));

  const today: DailyStats = {
    startEquity,
    endEquity,
    pnlRealized: todayRealized,
    pnlUnrealized: currentState.unrealizedPnl,
    fees: todayFees,
    returnPct,
    drawdownNowPct: currentDrawdown,
    drawdownMaxPct: maxDrawdownPct,
    grossNotional,
    netExposure,
    leverageUsed,
    concentrationTop1Pct,
    concentrationTop3Pct,
    tradesCount: todayTrades.length,
    winRate,
    profitFactor,
    avgWin,
    avgLoss,
    feesRatio,
    consecutiveLosses,
    topWinners,
    topLosers,
  };

  const totalFees = currentState.totalFees ?? currentState.trades?.reduce((sum: number, t: any) => sum + t.fee, 0) ?? 0;
  const isPaused = currentState.isPaused ?? !(currentState.autoEnabled ?? true);

  return {
    dayKey: targetDay,
    timezone: TIMEZONE,
    account: {
      id: accountId,
      equity: currentState.equity,
      cash: currentState.cash,
      unrealized: currentState.unrealizedPnl,
      realized: currentState.realizedPnl,
      fees: totalFees,
      autoEnabled: !isPaused,
    },
    today,
    equityCurve,
    positions: dailyPositions,
    trades: todayTrades,
  };
}

export async function toggleAutoTrading(account: string): Promise<{ autoEnabled: boolean }> {
  switch (account) {
    case "paper":
      paperEngine.togglePause();
      return { autoEnabled: !paperEngine.getState().isPaused };
    case "ready":
      paperReadyEngine.togglePause();
      return { autoEnabled: !paperReadyEngine.getState().isPaused };
    case "bi":
      paperBiEngine.togglePause();
      return { autoEnabled: !paperBiEngine.getState().isPaused };
    case "shortlab":
      shortLabEngine.toggleAuto();
      return { autoEnabled: shortLabEngine.getState().autoEnabled };
    default:
      throw new Error(`Unknown account: ${account}`);
  }
}
