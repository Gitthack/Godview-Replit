import { readRecentLogs, type TradeLogEntry } from "./guards/tradeLogger";

function summarize(hours: number = 24): void {
  const logs = readRecentLogs(hours);

  if (logs.length === 0) {
    console.log(`No trade events in the last ${hours}h.`);
    return;
  }

  const opens = logs.filter(l => l.actionType.startsWith("OPEN"));
  const closes = logs.filter(l => l.actionType.includes("CLOSE") && !l.actionType.includes("BLOCKED"));
  const blocked = logs.filter(l => l.actionType.includes("BLOCKED"));

  const wins = closes.filter(l => (l.realizedPnl ?? 0) > 0);
  const losses = closes.filter(l => (l.realizedPnl ?? 0) < 0);

  const totalPnl = closes.reduce((sum, l) => sum + (l.realizedPnl ?? 0), 0);
  const totalFees = logs.reduce((sum, l) => sum + l.fee, 0);
  const totalWin = wins.reduce((sum, l) => sum + (l.realizedPnl ?? 0), 0);
  const totalLoss = Math.abs(losses.reduce((sum, l) => sum + (l.realizedPnl ?? 0), 0));
  const profitFactor = totalLoss > 0 ? totalWin / totalLoss : totalWin > 0 ? Infinity : 0;
  const winRate = closes.length > 0 ? (wins.length / closes.length * 100).toFixed(1) : "0.0";
  const avgPnl = closes.length > 0 ? (totalPnl / closes.length).toFixed(4) : "0.0000";

  const dupCloseCount = blocked.filter(l => l.guardrail?.blockedBy?.includes("Duplicate")).length;

  const slippageBySymbol: Record<string, { total: number; count: number }> = {};
  for (const l of logs) {
    if (l.slippagePct > 0) {
      if (!slippageBySymbol[l.symbol]) slippageBySymbol[l.symbol] = { total: 0, count: 0 };
      slippageBySymbol[l.symbol].total += l.slippagePct;
      slippageBySymbol[l.symbol].count++;
    }
  }
  const topSlippage = Object.entries(slippageBySymbol)
    .map(([symbol, { total, count }]) => ({ symbol, avgSlippage: total / count }))
    .sort((a, b) => b.avgSlippage - a.avgSlippage)
    .slice(0, 5);

  console.log(`\n========== TRADE REVIEW (Last ${hours}h) ==========`);
  console.log(`Period: ${new Date(Date.now() - hours * 3600000).toISOString()} -> ${new Date().toISOString()}`);
  console.log(`\n--- Summary ---`);
  console.log(`Total Events: ${logs.length} (${opens.length} opens, ${closes.length} closes, ${blocked.length} blocked)`);
  console.log(`Total PnL: $${totalPnl.toFixed(2)}`);
  console.log(`Total Fees: $${totalFees.toFixed(4)}`);
  console.log(`Win Rate: ${winRate}% (${wins.length}W / ${losses.length}L)`);
  console.log(`Profit Factor: ${profitFactor === Infinity ? "INF" : profitFactor.toFixed(2)}`);
  console.log(`Avg PnL/Close: $${avgPnl}`);
  console.log(`Duplicate Close Blocked: ${dupCloseCount}`);

  if (topSlippage.length > 0) {
    console.log(`\n--- Top Symbols by Slippage ---`);
    for (const { symbol, avgSlippage } of topSlippage) {
      console.log(`  ${symbol}: ${(avgSlippage * 100).toFixed(3)}%`);
    }
  }

  const byAccount: Record<string, typeof closes> = {};
  for (const l of closes) {
    if (!byAccount[l.account]) byAccount[l.account] = [];
    byAccount[l.account].push(l);
  }
  if (Object.keys(byAccount).length > 1) {
    console.log(`\n--- By Account ---`);
    for (const [acc, trades] of Object.entries(byAccount)) {
      const accPnl = trades.reduce((s, l) => s + (l.realizedPnl ?? 0), 0);
      console.log(`  ${acc}: ${trades.length} closes, PnL: $${accPnl.toFixed(2)}`);
    }
  }

  console.log(`\n================================================\n`);
}

const hours = parseInt(process.argv[2] || "24");
summarize(hours);
