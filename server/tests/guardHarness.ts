import { tryClose, computeTpMovePct, MIN_TP1_MOVE_PCT } from "../guards/exitGuard";
import { logTradeEvent } from "../guards/tradeLogger";
import { getExecutionPrice } from "../binance";

const TEST_POSITION = {
  positionId: "pos-test-1",
  symbol: "BTCUSDT",
  side: "LONG" as const,
  entryPrice: 100,
  entryMark: 100,
  qty: 0.1,
  notionalUsd: 1000,
};

function logHarness(tag: string, msg: string) {
  console.log(`[HARNESS_${tag}] ${msg}`);
}

function testDedup() {
  logHarness("DEDUP", "--- Unified EXIT dedup test ---");

  const ctx = {
    symbol: TEST_POSITION.symbol,
    positionId: TEST_POSITION.positionId,
    action: "CLOSE_TEST",
    tpLevel: "TEST",
    entryPrice: TEST_POSITION.entryPrice,
    exitPrice: TEST_POSITION.entryPrice + 1,
    qty: TEST_POSITION.qty,
    feeRate: 0.0008,
    side: TEST_POSITION.side,
  };

  const first = tryClose(TEST_POSITION.positionId, TEST_POSITION.symbol, "CLOSE_TEST", ctx);

  logTradeEvent({
    symbol: TEST_POSITION.symbol,
    actionType: first.allowed ? "HARNESS_DEDUP_ALLOWED" : "HARNESS_DEDUP_BLOCKED",
    account: "harness",
    positionId: TEST_POSITION.positionId,
    entryPrice: TEST_POSITION.entryPrice,
    entryMark: TEST_POSITION.entryMark,
    price: ctx.exitPrice,
    mark: ctx.exitPrice,
    qty: ctx.qty,
    reason: first.reason,
    guardrail: { allowed: first.allowed, blockedBy: first.allowed ? null : first.reason, costEstimate: first.estimatedCostUsd, expectedProfit: first.expectedProfitUsd },
  });

  const second = tryClose(TEST_POSITION.positionId, TEST_POSITION.symbol, "CLOSE_TEST_2", ctx);

  logTradeEvent({
    symbol: TEST_POSITION.symbol,
    actionType: second.allowed ? "HARNESS_DEDUP_ALLOWED" : "HARNESS_DEDUP_BLOCKED",
    account: "harness",
    positionId: TEST_POSITION.positionId,
    entryPrice: TEST_POSITION.entryPrice,
    entryMark: TEST_POSITION.entryMark,
    price: ctx.exitPrice,
    mark: ctx.exitPrice,
    qty: ctx.qty,
    reason: second.reason,
    guardrail: { allowed: second.allowed, blockedBy: second.allowed ? null : second.reason, costEstimate: second.estimatedCostUsd, expectedProfit: second.expectedProfitUsd },
  });

  const bucket = Math.floor(Date.now() / 5000);
  const dedupKey = `${TEST_POSITION.positionId}:EXIT:${bucket}`;

  logHarness("DEDUP", `first=${first.allowed ? "ALLOWED" : "BLOCKED"} second=${second.allowed ? "ALLOWED" : "BLOCKED"} blockedBy=${second.reason} dedupKey=${dedupKey}`);

  if (first.allowed && !second.allowed) {
    logHarness("DEDUP", "PASS: First close allowed, second blocked by unified EXIT dedup");
  } else {
    logHarness("DEDUP", `FAIL: Expected first=ALLOWED second=BLOCKED, got first=${first.allowed} second=${second.allowed}`);
  }
}

async function testSlippage() {
  logHarness("SLIP", "--- Slippage dry-run test ---");

  const symbol = "BTCUSDT";
  const notional = 5000;

  try {
    const { getMarkPrice } = await import("../binance");
    const liveMarkStr = await getMarkPrice(symbol);
    const liveMark = liveMarkStr ? parseFloat(liveMarkStr) : 67000;

    logHarness("SLIP", `Using live mark price for ${symbol}: $${liveMark.toFixed(2)}`);

    const { price: fillPrice, slippagePct } = await getExecutionPrice(symbol, "SELL", notional, liveMark);

    logHarness("SLIP", `decision=${liveMark.toFixed(2)} fill=${fillPrice.toFixed(6)} slip=${slippagePct.toFixed(4)}%`);

    if (slippagePct === 0) {
      logHarness("SLIP", "WARNING: orderbook sim returned same price as decision — slippage is 0. Deep book + small notional can cause this.");
    } else {
      logHarness("SLIP", `PASS: Non-zero slippage detected (${slippagePct.toFixed(4)}%)`);
    }
  } catch (err: any) {
    logHarness("SLIP", `ERROR: getExecutionPrice failed: ${err.message}`);
  }
}

function testTp1Precheck() {
  logHarness("TP1", "--- TP1 precheck simulation ---");
  logHarness("TP1", `MIN_TP1_MOVE_PCT threshold = ${MIN_TP1_MOVE_PCT}%`);

  const entry = 100;

  const mark1 = 100.2;
  const move1 = computeTpMovePct(entry, mark1, "LONG");
  const skip1 = move1 < MIN_TP1_MOVE_PCT;
  logHarness("TP1", `case1: mark=${mark1} move=${move1.toFixed(3)}% ${skip1 ? "SKIP" : "ATTEMPT"} (expected SKIP)`);
  if (skip1) {
    logHarness("TP1", "case1 PASS: TP1 correctly skipped, no guard call needed");
  } else {
    logHarness("TP1", "case1 FAIL: TP1 should have been skipped");
  }

  const mark2 = 101.0;
  const move2 = computeTpMovePct(entry, mark2, "LONG");
  const skip2 = move2 < MIN_TP1_MOVE_PCT;
  logHarness("TP1", `case2: mark=${mark2} move=${move2.toFixed(3)}% ${skip2 ? "SKIP" : "ATTEMPT"} (expected ATTEMPT)`);

  if (!skip2) {
    const ctx2 = {
      symbol: "ETHUSDT",
      positionId: "pos-test-tp1",
      action: "CLOSE_TP1",
      tpLevel: "TP1",
      entryPrice: entry,
      exitPrice: mark2,
      qty: 0.1,
      feeRate: 0.0008,
      side: "LONG" as const,
    };
    const result = tryClose("pos-test-tp1", "ETHUSDT", "CLOSE_TP1", ctx2);

    logTradeEvent({
      symbol: "ETHUSDT",
      actionType: result.allowed ? "HARNESS_TP1_ATTEMPT" : "HARNESS_TP1_BLOCKED",
      account: "harness",
      positionId: "pos-test-tp1",
      entryPrice: entry,
      entryMark: entry,
      price: mark2,
      mark: mark2,
      qty: 0.1,
      tpMovePct: move2,
      reason: result.reason,
      guardrail: { allowed: result.allowed, blockedBy: result.allowed ? null : result.reason, costEstimate: result.estimatedCostUsd, expectedProfit: result.expectedProfitUsd },
    });

    logHarness("TP1", `case2 tryClose result=${result.allowed ? "ALLOWED" : "BLOCKED"} reason=${result.reason}`);
    logHarness("TP1", "case2 PASS: TP1 correctly attempted via guard");
  } else {
    logHarness("TP1", "case2 FAIL: TP1 should have been attempted");
  }

  const mark3 = 99.5;
  const move3 = computeTpMovePct(entry, mark3, "LONG");
  const skip3 = move3 < MIN_TP1_MOVE_PCT;
  logHarness("TP1", `case3 (negative): mark=${mark3} move=${move3.toFixed(3)}% ${skip3 ? "SKIP" : "ATTEMPT"} (expected SKIP)`);
}

export async function runHarness() {
  console.log("\n" + "=".repeat(60));
  console.log("  GUARD HARNESS — Runtime verification");
  console.log("=".repeat(60) + "\n");

  testDedup();
  console.log();
  await testSlippage();
  console.log();
  testTp1Precheck();

  console.log("\n" + "=".repeat(60));
  console.log("  HARNESS COMPLETE");
  console.log("=".repeat(60) + "\n");
}

const isDirectRun = process.argv[1]?.includes("guardHarness") || process.env.GUARD_HARNESS === "1";
if (isDirectRun) {
  runHarness().then(() => process.exit(0)).catch((err) => {
    console.error("Harness failed:", err);
    process.exit(1);
  });
}
