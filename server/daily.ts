import { db } from "./db";
import { equitySnapshots, type InsertEquitySnapshot, type DailyState, type DailyStats, type EquitySnapshot, type DailyPosition, type Trade } from "@shared/schema";
import { eq, and, gte, lte, desc } from "drizzle-orm";
import { paperEngine } from "./paper";
import { paperV2Engine } from "./paper-v2";
import { shortLabEngine } from "./shortlab";

export const REPORT_VERSION = "recon-v3";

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

      case "paper-v2":
        const paperV2State = paperV2Engine.getState();
        state = {
          equity: paperV2State.equity,
          cash: paperV2State.cash,
          unrealizedPnl: paperV2State.unrealizedPnl,
          realizedPnl: paperV2State.realizedPnl,
          positions: paperV2State.positions,
          trades: paperV2State.trades,
        };
        totalFees = paperV2State.trades.reduce((sum, t) => sum + t.fee, 0);
        grossNotional = paperV2State.positions.reduce((sum, p) => sum + Math.abs(p.notional), 0);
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
      recordSnapshot("paper-v2"),
      recordSnapshot("shortlab"),
    ]);
  }, SNAPSHOT_INTERVAL_MS);

  Promise.all([
    recordSnapshot("paper"),
    recordSnapshot("paper-v2"),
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
    case "paper-v2":
      engine = paperV2Engine;
      accountId = "InTeL v2";
      initialCapital = 10000;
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
    side: p.side || (account === "shortlab" ? "SHORT" : "LONG"),
    entry: p.entryPrice,
    mark: p.markPrice,
    notional: p.notional,
    marginUsed: p.notional / (p.leverage || 1),
    leverage: p.leverage || 1,
    uPnl: p.unrealizedPnl,
    stopLoss: p.stopLossPrice ?? p.stopLoss,
    takeProfit: p.takeProfitPrice ?? p.takeProfit,
    signalReason: p.signalReason ?? p.reason,
    entryMode: p.entryMode,
    regime: p.currentRegime ?? p.regime,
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

export async function getMonthlySummary(account: string, month: string): Promise<{
  reportVersion: string;
  month: string;
  account: string;
  startEquity: number;
  endEquity: number;
  returnPct: number;
  totalPnl: number;
  realizedPnl: number;
  unrealizedPnl: number;
  fees: number;
  tradesCount: number;
  winRate: number;
  profitFactor: number;
  avgWin: number;
  avgLoss: number;
  maxDrawdownPct: number;
  tradingDays: number;
  openPositionsCount: number;
  reconciliation: {
    equityDelta: number;
    explainedDelta: number;
    realizedPnl: number;
    unrealizedPnl: number;
    fees: number;
    depositsWithdrawals: number;
    sumCashDeltaUsd: number;
    residual: number;
    warning: string | null;
  };
  dailyBreakdown: { day: string; pnl: number; trades: number; equity: number }[];
}> {
  const [yearStr, monthStr] = month.split("-");
  const year = parseInt(yearStr);
  const mon = parseInt(monthStr);

  const daysInMonth = new Date(year, mon, 0).getDate();
  const dayKeys: string[] = [];
  for (let d = 1; d <= daysInMonth; d++) {
    const dayKey = `${year}-${String(mon).padStart(2, "0")}-${String(d).padStart(2, "0")}`;
    dayKeys.push(dayKey);
  }

  let engine: any;
  let initialCapital: number;
  switch (account) {
    case "paper": engine = paperEngine; initialCapital = 10000; break;
    case "paper-v2": engine = paperV2Engine; initialCapital = 10000; break;
    case "shortlab": engine = shortLabEngine; initialCapital = 1000; break;
    default: throw new Error(`Unknown account: ${account}`);
  }

  const allTrades: Trade[] = engine.getState().trades || [];

  const monthStart = new Date(`${month}-01T00:00:00+08:00`).getTime();
  const lastDay = `${month}-${String(daysInMonth).padStart(2, "0")}`;
  const monthEnd = new Date(`${lastDay}T23:59:59.999+08:00`).getTime();

  const monthTrades = allTrades.filter((t: Trade) => t.timestamp >= monthStart && t.timestamp <= monthEnd);
  const closedTrades = monthTrades.filter((t: Trade) => t.action.includes("CLOSE") && t.pnl !== null);

  const wins = closedTrades.filter((t: Trade) => (t.pnl ?? 0) > 0);
  const losses = closedTrades.filter((t: Trade) => (t.pnl ?? 0) < 0);
  const totalWin = wins.reduce((sum, t) => sum + (t.pnl ?? 0), 0);
  const totalLoss = Math.abs(losses.reduce((sum, t) => sum + (t.pnl ?? 0), 0));
  const totalFees = monthTrades.reduce((sum, t) => sum + t.fee, 0);
  const totalRealized = closedTrades.reduce((sum, t) => sum + (t.pnl ?? 0), 0);

  const allSnapshots = await db
    .select()
    .from(equitySnapshots)
    .where(
      and(
        eq(equitySnapshots.account, account),
        gte(equitySnapshots.dayKey, dayKeys[0]),
        lte(equitySnapshots.dayKey, dayKeys[dayKeys.length - 1])
      )
    )
    .orderBy(equitySnapshots.timestamp);

  let startEquity = initialCapital;
  let endEquity = initialCapital;
  let maxEquity = initialCapital;
  let maxDrawdownPct = 0;

  if (allSnapshots.length > 0) {
    startEquity = allSnapshots[0].equity;
    endEquity = allSnapshots[allSnapshots.length - 1].equity;
    for (const snap of allSnapshots) {
      if (snap.equity > maxEquity) maxEquity = snap.equity;
      const dd = maxEquity > 0 ? ((maxEquity - snap.equity) / maxEquity) * 100 : 0;
      if (dd > maxDrawdownPct) maxDrawdownPct = dd;
    }
  }

  const returnPct = startEquity > 0 ? ((endEquity - startEquity) / startEquity) * 100 : 0;

  const dailyBreakdown: {
    day: string;
    pnl: number;
    trades: number;
    equity: number;
    startEquity: number;
    endEquity: number;
    returnPct: number;
    fees: number;
    winRate: number;
    profitFactor: number;
    avgWin: number;
    avgLoss: number;
    drawdownMaxPct: number;
    topWinners: { symbol: string; pnl: number }[];
    topLosers: { symbol: string; pnl: number }[];
    tradeDetails: {
      timestamp: number;
      symbol: string;
      action: string;
      price: number;
      qty: number;
      notional: number;
      fee: number;
      pnl: number | null;
      reason: string;
      side?: string;
    }[];
  }[] = [];
  const snapshotsByDay = new Map<string, typeof allSnapshots>();
  for (const snap of allSnapshots) {
    const daySnaps = snapshotsByDay.get(snap.dayKey) || [];
    daySnaps.push(snap);
    snapshotsByDay.set(snap.dayKey, daySnaps);
  }

  let tradingDays = 0;
  for (const dayKey of dayKeys) {
    const daySnaps = snapshotsByDay.get(dayKey);
    const dayTrades = monthTrades.filter(t => {
      const { start, end } = getDayBounds(dayKey);
      return t.timestamp >= start && t.timestamp <= end;
    });
    const dayClosedTrades = dayTrades.filter((t: Trade) => t.action.includes("CLOSE") && t.pnl !== null);
    const dayClosedPnl = dayClosedTrades.reduce((sum, t) => sum + (t.pnl ?? 0), 0);
    const dayFees = dayTrades.reduce((sum, t) => sum + t.fee, 0);
    const dayWins = dayClosedTrades.filter(t => (t.pnl ?? 0) > 0);
    const dayLosses = dayClosedTrades.filter(t => (t.pnl ?? 0) < 0);
    const dayTotalWin = dayWins.reduce((s, t) => s + (t.pnl ?? 0), 0);
    const dayTotalLoss = Math.abs(dayLosses.reduce((s, t) => s + (t.pnl ?? 0), 0));

    const pnlBySymbol = new Map<string, number>();
    for (const t of dayClosedTrades) {
      pnlBySymbol.set(t.symbol, (pnlBySymbol.get(t.symbol) || 0) + (t.pnl ?? 0));
    }
    const symbolPnls = Array.from(pnlBySymbol.entries()).map(([symbol, pnl]) => ({ symbol, pnl }));
    const topWinners = symbolPnls.filter(s => s.pnl > 0).sort((a, b) => b.pnl - a.pnl).slice(0, 3);
    const topLosers = symbolPnls.filter(s => s.pnl < 0).sort((a, b) => a.pnl - b.pnl).slice(0, 3);

    let dayStartEquity = 0;
    let dayEndEquity = 0;
    let dayMaxDD = 0;
    if (daySnaps && daySnaps.length > 0) {
      dayStartEquity = daySnaps[0].equity;
      dayEndEquity = daySnaps[daySnaps.length - 1].equity;
      let peak = dayStartEquity;
      for (const snap of daySnaps) {
        if (snap.equity > peak) peak = snap.equity;
        const dd = peak > 0 ? ((peak - snap.equity) / peak) * 100 : 0;
        if (dd > dayMaxDD) dayMaxDD = dd;
      }
    }

    if ((daySnaps && daySnaps.length > 0) || dayTrades.length > 0) {
      tradingDays++;
      dailyBreakdown.push({
        day: dayKey,
        pnl: dayClosedPnl,
        trades: dayTrades.length,
        equity: dayEndEquity || dayStartEquity,
        startEquity: dayStartEquity,
        endEquity: dayEndEquity,
        returnPct: dayStartEquity > 0 ? ((dayEndEquity - dayStartEquity) / dayStartEquity) * 100 : 0,
        fees: dayFees,
        winRate: dayClosedTrades.length > 0 ? dayWins.length / dayClosedTrades.length : 0,
        profitFactor: dayTotalLoss > 0 ? dayTotalWin / dayTotalLoss : (dayTotalWin > 0 ? Infinity : 0),
        avgWin: dayWins.length > 0 ? dayTotalWin / dayWins.length : 0,
        avgLoss: dayLosses.length > 0 ? dayTotalLoss / dayLosses.length : 0,
        drawdownMaxPct: dayMaxDD,
        topWinners,
        topLosers,
        tradeDetails: dayTrades.map(t => ({
          timestamp: t.timestamp,
          symbol: t.symbol,
          action: t.action,
          price: t.price,
          qty: t.qty || 0,
          notional: t.notional || 0,
          fee: t.fee,
          pnl: t.pnl ?? null,
          reason: t.reason || "",
          side: (t as any).side,
        })),
      });
    }
  }

  const engineState = engine.getState();
  const currentPositions = engineState.positions || [];
  const unrealizedPnl = currentPositions.reduce((sum: number, p: any) => sum + (p.unrealizedPnl || 0), 0);
  const openPositionsCount = currentPositions.length;

  const liveEquity = engineState.equity ?? endEquity;
  const liveCash = engineState.cash ?? endEquity;

  const isCurrentMonth = month === getDayKey().substring(0, 7);
  if (isCurrentMonth) {
    endEquity = liveEquity;
  }

  const cashStart = allSnapshots.length > 0 ? allSnapshots[0].cash : initialCapital;
  const cashEnd = isCurrentMonth ? liveCash : (allSnapshots.length > 0 ? allSnapshots[allSnapshots.length - 1].cash : initialCapital);
  const unrealizedStart = allSnapshots.length > 0 ? allSnapshots[0].unrealizedPnl : 0;
  const cashDelta = cashEnd - cashStart;
  const unrealizedDelta = unrealizedPnl - unrealizedStart;

  const marginInOpenPositions = currentPositions.reduce((sum: number, p: any) => {
    const mu = p.marginUsed || (p.notional / p.leverage);
    return sum + mu;
  }, 0);

  const equityDelta = endEquity - startEquity;
  const depositsWithdrawals = 0;
  const sumCashDeltaUsd = cashDelta;
  const explainedDelta = cashDelta + unrealizedDelta + depositsWithdrawals;
  const residual = equityDelta - explainedDelta;
  const RECONCILE_EPSILON = 50;
  const warning = Math.abs(residual) > RECONCILE_EPSILON
    ? `Residual $${residual.toFixed(2)} exceeds epsilon ($${RECONCILE_EPSILON}). Open: ${openPositionsCount}, uPnL: $${unrealizedPnl.toFixed(2)}, sumCashDelta: $${sumCashDeltaUsd.toFixed(2)}, fees: $${totalFees.toFixed(2)}`
    : null;

  return {
    reportVersion: REPORT_VERSION,
    month,
    account,
    startEquity,
    endEquity,
    returnPct,
    totalPnl: totalRealized + unrealizedPnl,
    realizedPnl: totalRealized,
    unrealizedPnl,
    fees: totalFees,
    tradesCount: monthTrades.length,
    winRate: closedTrades.length > 0 ? wins.length / closedTrades.length : 0,
    profitFactor: totalLoss > 0 ? totalWin / totalLoss : (totalWin > 0 ? Infinity : 0),
    avgWin: wins.length > 0 ? totalWin / wins.length : 0,
    avgLoss: losses.length > 0 ? totalLoss / losses.length : 0,
    maxDrawdownPct,
    tradingDays,
    openPositionsCount,
    reconciliation: { equityDelta, explainedDelta, realizedPnl: totalRealized, unrealizedPnl, fees: totalFees, depositsWithdrawals, sumCashDeltaUsd, residual, warning },
    dailyBreakdown,
  };
}

export function getAvailableMonths(): string[] {
  const months: string[] = [];
  const now = new Date();
  for (let i = 0; i < 6; i++) {
    const date = new Date(now.getFullYear(), now.getMonth() - i, 1);
    months.push(`${date.getFullYear()}-${String(date.getMonth() + 1).padStart(2, "0")}`);
  }
  return months;
}

export async function toggleAutoTrading(account: string): Promise<{ autoEnabled: boolean }> {
  switch (account) {
    case "paper":
      paperEngine.togglePause();
      return { autoEnabled: !paperEngine.getState().isPaused };
    case "paper-v2":
      paperV2Engine.togglePause();
      return { autoEnabled: !paperV2Engine.getState().isPaused };
    case "shortlab":
      shortLabEngine.toggleAuto();
      return { autoEnabled: shortLabEngine.getState().autoEnabled };
    default:
      throw new Error(`Unknown account: ${account}`);
  }
}
