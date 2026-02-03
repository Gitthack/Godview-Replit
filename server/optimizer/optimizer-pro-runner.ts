import crypto from "crypto";

function uuidv4(): string {
  return crypto.randomUUID();
}
import {
  OptimizerProJobRequest,
  OptimizerProJobState,
  OptimizerProResult,
  OptimizerProStats,
  OptimizerProProgress,
  LongParams,
  ShortParams,
  StrategyPackage,
  ValidationReport,
  DataQualityReport,
  OptimizerStage,
  OptimizerJobStatus,
  AccountConfig,
  ProBacktestMetrics,
  CostModel,
  HardGuardStats,
} from "@shared/schema";
import {
  hardValidate,
  aggregateHardGuardStats,
  type BacktestStats,
  type TradeRecord,
  type CandleData,
  type ValidationConfig,
} from "../sanity-hard";
import {
  pausePolling,
  resumePolling,
  fetchKlinesPagedForOptimizer,
  RawKline,
  fetchFundingHistory,
  fetchCurrentFundingRate,
  FundingRate,
  get24hrTickers,
} from "../binance";
import { resetDiskCacheStats, getDiskCacheStats } from "../disk-cache";
import { resetTokenBucketStats, getTokenBucketStats } from "../token-bucket";
import {
  runProBacktest,
  runHoldoutValidation,
  runRobustnessTest,
} from "./pro-backtest-engine";

const activeProJobs = new Map<string, OptimizerProJobState>();
const sseClients = new Map<string, Set<(data: any) => void>>();

export function getProJob(jobId: string): OptimizerProJobState | undefined {
  return activeProJobs.get(jobId);
}

export function subscribeToProJob(
  jobId: string,
  callback: (data: any) => void
): () => void {
  if (!sseClients.has(jobId)) {
    sseClients.set(jobId, new Set());
  }
  sseClients.get(jobId)!.add(callback);

  return () => {
    sseClients.get(jobId)?.delete(callback);
  };
}

function sendProProgress(jobId: string, data: Partial<OptimizerProProgress>): void {
  const job = activeProJobs.get(jobId);
  if (job && data.progress !== undefined) {
    job.progress = data.progress;
  }
  if (job && data.stage) {
    job.stage = data.stage;
  }
  if (data.log) {
    job?.logs.push(data.log);
  }

  const clients = sseClients.get(jobId);
  if (clients) {
    Array.from(clients).forEach((callback) => {
      callback({ type: "progress", ...data });
    });
  }
}

function sendProStats(jobId: string, stats: OptimizerProStats): void {
  const job = activeProJobs.get(jobId);
  if (job) {
    job.stats = stats;
  }

  const clients = sseClients.get(jobId);
  if (clients) {
    Array.from(clients).forEach((callback) => {
      callback({ type: "stats", stats });
    });
  }
}

function sendProResult(jobId: string, result: OptimizerProResult): void {
  const clients = sseClients.get(jobId);
  if (clients) {
    Array.from(clients).forEach((callback) => {
      callback({ type: "result", result });
    });
  }
}

export function createProJob(request: OptimizerProJobRequest): string {
  const jobId = uuidv4();
  const job: OptimizerProJobState = {
    jobId,
    status: "pending",
    side: request.side,
    request,
    progress: 0,
    stage: "fetching_symbols" as OptimizerStage,
    logs: [],
    symbols: [],
    results: [],
    startedAt: Date.now(),
  };
  activeProJobs.set(jobId, job);
  return jobId;
}

export async function startProOptimization(jobId: string): Promise<void> {
  const job = activeProJobs.get(jobId);
  if (!job) return;

  job.status = "running";
  pausePolling();
  resetDiskCacheStats();
  resetTokenBucketStats();

  const runStats: OptimizerProStats = {
    cacheHits: 0,
    diskHits: 0,
    apiFetches: 0,
    retries429: 0,
    avgFetchTimeMs: 0,
    workersUsed: 1,
    totalTimeMs: 0,
    candidatesProcessed: 0,
    symbolsProcessed: 0,
  };

  try {
    const { request } = job;
    const isLong = request.side === "LONG";

    sendProProgress(jobId, {
      stage: "fetching_symbols" as OptimizerStage,
      log: "Stage 0: Fetching top symbols by volume...",
      progress: 2,
    });

    const symbols = await getTopSymbols(request.topK);
    job.symbols = symbols;

    if (symbols.length === 0) {
      job.status = "completed";
      job.completedAt = Date.now();
      job.results = [];
      resumePolling();
      sendProProgress(jobId, {
        stage: "done" as OptimizerStage,
        log: "No symbols found to optimize",
        progress: 100,
      });
      return;
    }

    sendProProgress(jobId, {
      stage: "fetching_klines" as OptimizerStage,
      log: `Stage 0: Fetching klines for ${symbols.length} symbols...`,
      progress: 5,
    });

    const symbolKlines = new Map<string, RawKline[]>();
    const dataQuality: DataQualityReport = {
      missingBars: 0,
      timeAlignmentErrors: 0,
      priceMode: request.priceMode,
      dataSource: "LIVE",
      symbolsCovered: 0,
      barsProcessed: 0,
      fundingRatesAvailable: false,
      warnings: [],
    };

    const expectedBars = Math.ceil((request.days * 24 * 60) / 30);
    const minBarsRequired = Math.floor(expectedBars * 0.95);
    let totalFetchTimeMs = 0;
    let fetchCount = 0;

    for (const symbol of symbols) {
      const result = await fetchKlinesPagedForOptimizer(symbol, request.days, 6);

      if (result.stats) {
        if (result.stats.cacheHit) runStats.cacheHits++;
        else if (result.stats.diskHit) runStats.diskHits++;
        else runStats.apiFetches++;
        totalFetchTimeMs += result.stats.fetchTimeMs;
        fetchCount++;
      }

      if (result.klines.length >= minBarsRequired) {
        symbolKlines.set(symbol, result.klines);
        dataQuality.symbolsCovered++;
        dataQuality.barsProcessed += result.klines.length;
      } else {
        const missing = expectedBars - result.klines.length;
        dataQuality.missingBars += missing;
        dataQuality.warnings.push(
          `${symbol}: Only ${result.klines.length}/${expectedBars} bars (${missing} missing)`
        );
      }

      runStats.symbolsProcessed++;
      runStats.avgFetchTimeMs = totalFetchTimeMs / fetchCount;

      if (runStats.symbolsProcessed % 5 === 0) {
        sendProStats(jobId, runStats);
        sendProProgress(jobId, {
          stage: "fetching_klines" as OptimizerStage,
          log: `Fetched ${runStats.symbolsProcessed}/${symbols.length} symbols`,
          progress: 5 + (runStats.symbolsProcessed / symbols.length) * 15,
        });
      }
    }

    job.dataQuality = dataQuality;

    if (symbolKlines.size === 0) {
      job.status = "completed";
      job.completedAt = Date.now();
      job.results = [];
      resumePolling();
      sendProProgress(jobId, {
        stage: "done" as OptimizerStage,
        log: "No valid symbol data after filtering",
        progress: 100,
      });
      return;
    }

    let fundingRates: FundingRate[] = [];
    let currentFundingRate = 0.0001;

    if (request.costModel.includeFunding) {
      sendProProgress(jobId, {
        stage: "fetching_klines" as OptimizerStage,
        log: "Fetching funding rate data...",
        progress: 22,
      });

      const now = Date.now();
      const startTime = now - request.days * 24 * 60 * 60 * 1000;

      try {
        const firstSymbol = symbols[0];
        fundingRates = await fetchFundingHistory(firstSymbol, startTime, now);
        currentFundingRate = await fetchCurrentFundingRate(firstSymbol);
        dataQuality.fundingRatesAvailable = fundingRates.length > 0;

        if (fundingRates.length === 0) {
          dataQuality.warnings.push(
            "Historical funding rates unavailable, using approximate mode"
          );
        }
      } catch (err) {
        dataQuality.warnings.push("Funding rate fetch failed, using approximate mode");
      }
    }

    sendProProgress(jobId, {
      stage: "running_backtest" as OptimizerStage,
      log: "Stage 1: Quick screening with proxy metrics...",
      progress: 25,
    });

    const stage1Candidates = generateStage1Params(isLong, 30);
    const stage1Results: { params: LongParams | ShortParams; score: number }[] = [];

    const accountConfig: AccountConfig = request.accountConfig || {
      initialEquityUSDT: 1000,
      leverage: isLong ? 3 : 2,
      positionSizingMode: "RISK_PCT",
      riskPerTrade: 1.0,
      marginPerTradeUSDT: 100,
      maxMarginUsePct: 0.9,
      maxOpenPositions: 1,
    };

    const proConfig = {
      priceMode: request.priceMode,
      costModel: request.costModel,
      side: request.side,
      initialEquity: accountConfig.initialEquityUSDT,
      leverage: accountConfig.leverage,
      riskPerTrade: accountConfig.riskPerTrade || 1.0,
      maxPositions: accountConfig.maxOpenPositions || 1,
    };

    const allKlines = Array.from(symbolKlines.values()).flat();

    for (let i = 0; i < stage1Candidates.length; i++) {
      const params = stage1Candidates[i];
      let totalScore = 0;
      let symbolCount = 0;

      const symbolEntries = Array.from(symbolKlines.entries());
      for (const [symbol, klines] of symbolEntries) {
        const result = runProBacktest(
          klines,
          params,
          proConfig,
          fundingRates,
          currentFundingRate
        );

        if (result.metrics.trades >= 5) {
          totalScore += result.metrics.score;
          symbolCount++;
        }
      }

      if (symbolCount > 0) {
        stage1Results.push({
          params,
          score: totalScore / symbolCount,
        });
      }

      runStats.candidatesProcessed++;

      if ((i + 1) % 5 === 0) {
        sendProProgress(jobId, {
          stage: "running_backtest" as OptimizerStage,
          log: `Stage 1: Screened ${i + 1}/${stage1Candidates.length} candidates`,
          progress: 25 + ((i + 1) / stage1Candidates.length) * 20,
        });
        sendProStats(jobId, runStats);
      }
    }

    stage1Results.sort((a, b) => b.score - a.score);
    const topK1 = stage1Results.slice(0, 8);

    if (topK1.length === 0) {
      job.status = "completed";
      job.completedAt = Date.now();
      job.results = [];
      resumePolling();
      sendProProgress(jobId, {
        stage: "done" as OptimizerStage,
        log: "Stage 1: No candidates passed quick screening",
        progress: 100,
      });
      return;
    }

    sendProProgress(jobId, {
      stage: "running_backtest" as OptimizerStage,
      log: `Stage 2: Full backtest with ${topK1.length} top candidates...`,
      progress: 50,
    });

    const stage2Candidates = generateStage2Params(topK1.map((r) => r.params), isLong, 60);
    const stage2Results: OptimizerProResult[] = [];

    for (let i = 0; i < stage2Candidates.length; i++) {
      const params = stage2Candidates[i];
      let totalMetrics: ProBacktestMetrics | null = null;
      let holdoutPassed = true;
      let robustPassed = true;

      const symbolEntriesS2 = Array.from(symbolKlines.entries());
      for (const [symbol, klines] of symbolEntriesS2) {
        const holdoutResult = runHoldoutValidation(
          klines,
          params,
          proConfig,
          fundingRates,
          currentFundingRate,
          0.2
        );

        if (!holdoutResult.passed) {
          holdoutPassed = false;
        }

        if (!totalMetrics) {
          totalMetrics = holdoutResult.mainMetrics;
        } else {
          totalMetrics.returnPct += holdoutResult.mainMetrics.returnPct;
          totalMetrics.trades += holdoutResult.mainMetrics.trades;
          totalMetrics.maxDDPct = Math.max(
            totalMetrics.maxDDPct,
            holdoutResult.mainMetrics.maxDDPct
          );
        }
      }

      if (totalMetrics && totalMetrics.trades >= request.thresholds.minTrades) {
        totalMetrics.returnPct /= symbolKlines.size;

        const robustResult = runRobustnessTest(
          allKlines.slice(0, 1000),
          params,
          proConfig,
          fundingRates,
          currentFundingRate,
          0.1
        );
        robustPassed = robustResult.passed;

        const validationReport = createValidationReport(
          totalMetrics,
          request.thresholds,
          holdoutPassed,
          robustPassed
        );

        const result: OptimizerProResult = {
          rank: 0,
          params,
          metrics: totalMetrics,
          windowScores: [],
          validationReport,
          costBreakdown: totalMetrics.costBreakdown,
          diagnostics: `holdout=${holdoutPassed ? "PASS" : "FAIL"}, robust=${robustPassed ? "PASS" : "FAIL"}`,
        };

        stage2Results.push(result);
        sendProResult(jobId, result);
      }

      runStats.candidatesProcessed++;

      if ((i + 1) % 10 === 0) {
        sendProProgress(jobId, {
          stage: "running_backtest" as OptimizerStage,
          log: `Stage 2: Tested ${i + 1}/${stage2Candidates.length} candidates`,
          progress: 50 + ((i + 1) / stage2Candidates.length) * 40,
        });
        sendProStats(jobId, runStats);
      }
    }

    stage2Results.sort((a, b) => b.metrics.score - a.metrics.score);
    for (let i = 0; i < stage2Results.length; i++) {
      stage2Results[i].rank = i + 1;
    }

    // Hard Guard validation - filter ok vs flagged results
    const hardGuardConfig: ValidationConfig = {
      feeRate: request.costModel.feeRate,
      interval: request.interval,
      minBarsRequired: 60,
      lookbackPeriod: 20,
    };

    const okResults: OptimizerProResult[] = [];
    const flaggedResults: OptimizerProResult[] = [];
    const hardGuardResults: { ok: boolean; reasons: string[]; ruleViolations: string[] }[] = [];

    const initialEquity = request.accountConfig?.initialEquityUSDT || 1000;
    for (const result of stage2Results) {
      const stats: BacktestStats = {
        totalTrades: result.metrics.trades,
        winRate: result.metrics.winRate,
        returnPct: result.metrics.returnPct,
        maxDrawdownPct: result.metrics.maxDDPct,
        totalFees: result.costBreakdown.totalFeeCost,
        totalNotional: result.costBreakdown.totalFeeCost / request.costModel.feeRate,
        initialEquity: initialEquity,
        finalEquity: initialEquity * (1 + result.metrics.returnPct / 100),
        durationDays: request.days,
        profitFactor: result.metrics.profitFactor,
      };

      const candles: CandleData[] = allKlines.slice(0, 200).map((k: any) => ({
        openTime: k[0],
        closeTime: k[6],
        open: parseFloat(k[1]),
        high: parseFloat(k[2]),
        low: parseFloat(k[3]),
        close: parseFloat(k[4]),
        volume: parseFloat(k[5]),
      }));

      const hardGuardResult = hardValidate(stats, [], candles, hardGuardConfig);
      hardGuardResults.push(hardGuardResult);

      result.hardGuard = hardGuardResult;

      if (hardGuardResult.ok) {
        okResults.push(result);
      } else {
        flaggedResults.push(result);
      }
    }

    const hardGuardStats = aggregateHardGuardStats(hardGuardResults);

    job.results = okResults.slice(0, 10);
    job.flaggedResults = flaggedResults.slice(0, 20);
    job.hardGuardStats = hardGuardStats;
    job.status = "completed";
    job.completedAt = Date.now();

    const topResult = job.results[0];
    if (topResult && topResult.validationReport.passed && topResult.hardGuard?.ok) {
      job.strategyPackage = {
        id: uuidv4(),
        side: request.side,
        symbolSet: job.symbols,
        params: topResult.params,
        costModel: request.costModel,
        validationReport: topResult.validationReport,
        metrics: topResult.metrics,
        createdAt: Date.now(),
        status: "PENDING",
      };
    }

    runStats.totalTimeMs = Date.now() - job.startedAt;
    sendProStats(jobId, runStats);

    resumePolling();

    const hardGuardMsg = hardGuardStats.flaggedCount > 0 
      ? ` (${hardGuardStats.flaggedCount} flagged by Hard Guard)`
      : "";
    sendProProgress(jobId, {
      stage: "done" as OptimizerStage,
      log: `Done! ${job.results.length} strategies passed${hardGuardMsg}. Top score: ${topResult?.metrics.score.toFixed(2) || 0}`,
      progress: 100,
      partialResults: job.results,
    });
  } catch (error: any) {
    resumePolling();
    job.status = "failed";
    job.error = error.message || "Unknown error";
    job.completedAt = Date.now();

    sendProProgress(jobId, {
      stage: "error" as OptimizerStage,
      log: `Optimization failed: ${job.error}`,
      progress: 0,
    });
  }
}

async function getTopSymbols(count: number): Promise<string[]> {
  const tickers = await get24hrTickers();
  const usdtPairs = tickers
    .filter((t: any) => t.symbol.endsWith("USDT"))
    .sort((a: any, b: any) => parseFloat(b.quoteVolume) - parseFloat(a.quoteVolume))
    .slice(0, count);

  return usdtPairs.map((t: any) => t.symbol);
}

function generateStage1Params(isLong: boolean, count: number): (LongParams | ShortParams)[] {
  const params: (LongParams | ShortParams)[] = [];

  for (let i = 0; i < count; i++) {
    if (isLong) {
      params.push({
        entryMaxRSI: 60 + Math.random() * 20,
        entryMaxDist20: 0.01 + Math.random() * 0.03,
        volMultiplier: 1.0 + Math.random() * 1.0,
        rangeMax: 0.02 + Math.random() * 0.03,
        squeezeRatio: 0.6 + Math.random() * 0.3,
        peakZoneBuffer: 0.005 + Math.random() * 0.015,
        emaRetestBand: 0.002 + Math.random() * 0.008,
        stallBars: 3 + Math.floor(Math.random() * 5),
        stallExitPct: 0.3 + Math.random() * 0.4,
        runnerConfirmBars: 1 + Math.floor(Math.random() * 3),
      });
    } else {
      params.push({
        minRSIToShort: 55 + Math.random() * 20,
        maxDownDist20Entry: 0.01 + Math.random() * 0.02,
        cooldownMs: 60000 + Math.random() * 180000,
        timeStopBars: 10 + Math.floor(Math.random() * 20),
        hardExitAboveEma20: Math.random() > 0.5,
        tp1Pct: 0.02 + Math.random() * 0.03,
        tp2Pct: 0.04 + Math.random() * 0.04,
        runnerPct: 0.2 + Math.random() * 0.3,
        wickBodyRatio: 0.5 + Math.random() * 1.0,
        breakdownVolMultiplier: 1.0 + Math.random() * 0.5,
      });
    }
  }

  return params;
}

function generateStage2Params(
  baseParams: (LongParams | ShortParams)[],
  isLong: boolean,
  count: number
): (LongParams | ShortParams)[] {
  const params: (LongParams | ShortParams)[] = [...baseParams];
  const perturbations = [0.95, 0.97, 1.03, 1.05, 1.10];

  for (const base of baseParams) {
    for (const perturb of perturbations) {
      if (params.length >= count) break;

      const perturbed = { ...base };
      const keys = Object.keys(perturbed) as (keyof typeof perturbed)[];

      for (const key of keys) {
        const value = perturbed[key];
        if (typeof value === "number") {
          (perturbed as any)[key] = value * perturb;
        }
      }

      params.push(perturbed as LongParams | ShortParams);
    }
  }

  return params.slice(0, count);
}

function createValidationReport(
  metrics: ProBacktestMetrics,
  thresholds: any,
  holdoutPassed: boolean,
  robustPassed: boolean
): ValidationReport {
  const minTradesPassed = metrics.trades >= thresholds.minTrades;
  const maxDDPassed = metrics.maxDDPct <= thresholds.maxDrawdownPct;
  const minWinRatePassed = metrics.winRate >= thresholds.minWinRate;
  const minScorePassed = metrics.score >= thresholds.minScore;
  const maxFeesRatioPassed = metrics.feesRatio <= thresholds.maxFeesRatio;

  const allPassed =
    minTradesPassed &&
    maxDDPassed &&
    minWinRatePassed &&
    minScorePassed &&
    maxFeesRatioPassed &&
    holdoutPassed &&
    robustPassed;

  const warnings: string[] = [];
  if (!minTradesPassed) warnings.push("Insufficient trades");
  if (!maxDDPassed) warnings.push("Drawdown too high");
  if (!minWinRatePassed) warnings.push("Win rate too low");
  if (!holdoutPassed) warnings.push("Failed holdout validation");
  if (!robustPassed) warnings.push("Failed robustness test");

  let recommendation: "DEPLOY" | "REVIEW" | "REJECT" = "REJECT";
  if (allPassed) {
    recommendation = "DEPLOY";
  } else if (
    minTradesPassed &&
    maxDDPassed &&
    (holdoutPassed || robustPassed)
  ) {
    recommendation = "REVIEW";
  }

  return {
    passed: allPassed,
    minTrades: {
      required: thresholds.minTrades,
      actual: metrics.trades,
      passed: minTradesPassed,
    },
    maxDrawdown: {
      required: thresholds.maxDrawdownPct,
      actual: metrics.maxDDPct,
      passed: maxDDPassed,
    },
    minWinRate: {
      required: thresholds.minWinRate,
      actual: metrics.winRate,
      passed: minWinRatePassed,
    },
    minScore: {
      required: thresholds.minScore,
      actual: metrics.score,
      passed: minScorePassed,
    },
    maxFeesRatio: {
      required: thresholds.maxFeesRatio,
      actual: metrics.feesRatio,
      passed: maxFeesRatioPassed,
    },
    stabilityAcrossWindows: {
      required: thresholds.minStability,
      actual: 0,
      passed: true,
    },
    overfitRatio: {
      required: thresholds.maxOverfitRatio,
      actual: 1,
      passed: true,
    },
    warnings,
    recommendation,
  };
}

export async function deployProStrategy(
  jobId: string
): Promise<{ success: boolean; message: string }> {
  const job = activeProJobs.get(jobId);
  if (!job || !job.strategyPackage) {
    return { success: false, message: "No strategy package found" };
  }

  if (!job.strategyPackage.validationReport.passed) {
    return {
      success: false,
      message: "Strategy did not pass validation thresholds",
    };
  }

  try {
    const fs = await import("fs").then((m) => m.promises);
    const path = "/data/deployed_strategy.json";

    job.strategyPackage.status = "DEPLOYED";
    job.strategyPackage.deployedAt = Date.now();

    await fs.mkdir("/data", { recursive: true });
    await fs.writeFile(path, JSON.stringify(job.strategyPackage, null, 2));

    return { success: true, message: "Strategy deployed to paper trading" };
  } catch (error: any) {
    return { success: false, message: error.message };
  }
}
