import { Response } from "express";
import { 
  OptimizerJobRequest, 
  OptimizerResult, 
  OptimizerProgress,
  OptimizerJobState,
  OptimizerStage,
  LongParams,
  ShortParams,
  BacktestMetrics,
  AccountConfig
} from "@shared/schema";
import { 
  runLongBacktest, 
  runShortBacktest, 
  generateLongParams, 
  generateShortParams,
  scoreMetrics
} from "./backtest-engine";
import type { RawKline } from "../binance";
import { fetchKlinesForOptimizer, get24hrTickers } from "../binance";

const activeJobs = new Map<string, OptimizerJobState>();
const sseClients = new Map<string, Response>();

export function generateJobId(): string {
  return `opt_${Date.now()}_${Math.random().toString(36).slice(2, 8)}`;
}

export function getJob(jobId: string): OptimizerJobState | undefined {
  return activeJobs.get(jobId);
}

export function getAllJobs(): OptimizerJobState[] {
  return Array.from(activeJobs.values());
}

export function registerSSEClient(jobId: string, res: Response): void {
  sseClients.set(jobId, res);
  res.on("close", () => {
    sseClients.delete(jobId);
  });
}

function sendProgress(jobId: string, progress: Partial<OptimizerProgress>): void {
  const client = sseClients.get(jobId);
  if (client && !client.writableEnded) {
    client.write(`data: ${JSON.stringify({ jobId, ...progress })}\n\n`);
  }
  
  const job = activeJobs.get(jobId);
  if (job && progress.progress !== undefined) {
    job.progress = progress.progress;
  }
  if (job && progress.stage !== undefined) {
    job.stage = progress.stage;
  }
  if (job && progress.log) {
    job.logs.push(progress.log);
  }
}

export async function startOptimizationJob(
  jobId: string,
  request: OptimizerJobRequest
): Promise<void> {
  const job: OptimizerJobState = {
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
  activeJobs.set(jobId, job);

  setImmediate(() => runOptimization(job));
}

async function runOptimization(job: OptimizerJobState): Promise<void> {
  job.status = "running";
  const { request } = job;
  const isLong = request.side === "LONG";
  
  const defaultAccountConfig: AccountConfig = {
    initialEquityUSDT: 1000,
    leverage: isLong ? 3 : 2,
    positionSizingMode: "RISK_PCT",
    riskPerTrade: 1.0,
    marginPerTradeUSDT: 100,
    maxMarginUsePct: 0.9,
    maxOpenPositions: 1,
  };
  const accountConfig = { ...defaultAccountConfig, ...request.accountConfig };

  try {
    sendProgress(job.jobId, {
      stage: "fetching_symbols" as OptimizerStage,
      log: "Fetching top symbols by volume...",
      progress: 0,
    });

    const symbols = await getTopSymbols(request.topK);
    job.symbols = symbols;
    
    sendProgress(job.jobId, {
      stage: "fetching_klines" as OptimizerStage,
      log: `Fetching ${request.days} days of kline data for ${symbols.length} symbols...`,
      progress: 5,
    });

    const symbolKlines = await fetchKlinesForOptimizer(symbols, request.days);
    
    sendProgress(job.jobId, {
      stage: "running_backtest" as OptimizerStage,
      log: `Loaded ${symbols.length} symbols with historical data`,
      progress: 15,
    });

    const longParamSets = isLong ? generateLongParams(request.numCandidates) : [];
    const shortParamSets = !isLong ? generateShortParams(request.numCandidates) : [];
    const numParams = isLong ? longParamSets.length : shortParamSets.length;

    const { trainDays, testDays, stepDays } = request.walkforward;

    let dataStartTime = Infinity;
    let dataEndTime = 0;
    const klinesEntries = Array.from(symbolKlines.entries());
    for (const [_, klines] of klinesEntries) {
      if (klines.length > 0) {
        dataStartTime = Math.min(dataStartTime, klines[0].openTime);
        dataEndTime = Math.max(dataEndTime, klines[klines.length - 1].closeTime);
      }
    }
    
    const actualDataDays = Math.floor((dataEndTime - dataStartTime) / (24 * 60 * 60 * 1000));
    const numWindows = Math.max(1, Math.floor((actualDataDays - trainDays - testDays) / stepDays) + 1);

    sendProgress(job.jobId, {
      stage: "running_backtest" as OptimizerStage,
      log: `Testing ${numParams} parameter sets across ${numWindows} walk-forward windows (${actualDataDays} days of data)...`,
      progress: 20,
    });

    const windowScores: Map<number, number[]> = new Map();
    for (let i = 0; i < numParams; i++) {
      windowScores.set(i, []);
    }

    for (let w = 0; w < numWindows; w++) {
      const windowStart = dataStartTime + w * stepDays * 24 * 60 * 60 * 1000;
      const trainEnd = windowStart + trainDays * 24 * 60 * 60 * 1000;
      const testEnd = Math.min(trainEnd + testDays * 24 * 60 * 60 * 1000, dataEndTime);

      const trainResults: { index: number; score: number }[] = [];
      
      for (let i = 0; i < numParams; i++) {
        const metrics = isLong
          ? runLongBacktest(symbolKlines, longParamSets[i], windowStart, trainEnd, accountConfig)
          : runShortBacktest(symbolKlines, shortParamSets[i], windowStart, trainEnd, accountConfig);
        
        const score = scoreMetrics(metrics);
        trainResults.push({ index: i, score });
      }

      trainResults.sort((a, b) => b.score - a.score);
      const topInWindow = trainResults.slice(0, 10);

      for (const { index } of topInWindow) {
        const testMetrics = isLong
          ? runLongBacktest(symbolKlines, longParamSets[index], trainEnd, testEnd, accountConfig)
          : runShortBacktest(symbolKlines, shortParamSets[index], trainEnd, testEnd, accountConfig);
        
        const testScore = scoreMetrics(testMetrics);
        windowScores.get(index)!.push(testScore);
      }

      const windowProgress = 20 + Math.floor((w / numWindows) * 55);
      sendProgress(job.jobId, {
        stage: "running_backtest" as OptimizerStage,
        log: `Window ${w + 1}/${numWindows} complete`,
        progress: windowProgress,
      });
    }

    sendProgress(job.jobId, {
      stage: "scoring" as OptimizerStage,
      log: "Aggregating walk-forward results...",
      progress: 80,
    });

    const aggregatedResults: {
      index: number;
      params: LongParams | ShortParams;
      avgScore: number;
      scores: number[];
    }[] = [];

    const wsEntries = Array.from(windowScores.entries());
    for (const [index, scores] of wsEntries) {
      if (scores.length > 0) {
        const avgScore = scores.reduce((a, b) => a + b, 0) / scores.length;
        aggregatedResults.push({
          index,
          params: isLong ? longParamSets[index] : shortParamSets[index],
          avgScore,
          scores,
        });
      }
    }

    aggregatedResults.sort((a, b) => b.avgScore - a.avgScore);

    sendProgress(job.jobId, {
      stage: "scoring" as OptimizerStage,
      log: "Computing final metrics for top candidates...",
      progress: 90,
    });

    const finalTestStart = dataEndTime - testDays * 24 * 60 * 60 * 1000;
    
    const topCandidates = aggregatedResults.slice(0, 10);
    const results: OptimizerResult[] = [];

    for (let rank = 0; rank < topCandidates.length; rank++) {
      const candidate = topCandidates[rank];
      const metrics = isLong
        ? runLongBacktest(symbolKlines, candidate.params as LongParams, finalTestStart, dataEndTime, accountConfig)
        : runShortBacktest(symbolKlines, candidate.params as ShortParams, finalTestStart, dataEndTime, accountConfig);
      
      results.push({
        rank: rank + 1,
        params: candidate.params,
        metrics,
        windowScores: candidate.scores,
      });
    }

    job.results = results;
    job.status = "completed";
    job.completedAt = Date.now();

    sendProgress(job.jobId, {
      stage: "done" as OptimizerStage,
      log: "Optimization complete!",
      progress: 100,
      partialResults: results,
    });

  } catch (error: any) {
    job.status = "failed";
    job.error = error.message || "Unknown error";
    job.completedAt = Date.now();

    sendProgress(job.jobId, {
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
