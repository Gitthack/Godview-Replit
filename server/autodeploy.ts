import crypto from "crypto";

export interface AutoDeployThresholds {
  winRateMin: number;
  tradesMin: number;
  maxDDMax: number;
  feesRatioMax: number;
  scoreMin: number;
}

export interface StrategyParams {
  [key: string]: any;
}

export interface StrategyMetrics {
  returnPct: number;
  maxDDPct: number;
  trades: number;
  winRate: number;
  profitFactor: number;
  feesRatio: number;
  score: number;
}

export interface ActiveStrategy {
  params: StrategyParams;
  metrics: StrategyMetrics;
  source: string;
  adoptedAt: number;
  versionId: string;
}

export interface DeploymentHistoryEntry {
  side: "LONG" | "SHORT";
  params: StrategyParams;
  metrics: StrategyMetrics;
  adoptedAt: number;
  versionId: string;
}

export interface AutoDeploySettings {
  enabled: boolean;
  thresholds: AutoDeployThresholds;
  active: {
    long?: ActiveStrategy;
    short?: ActiveStrategy;
  };
  history: DeploymentHistoryEntry[];
  lastEvaluatedAt: number | null;
}

export interface IntelRuntimeParams {
  longParams?: StrategyParams;
  shortParams?: StrategyParams;
}

export interface EligibilityResult {
  eligible: boolean;
  reasons: string[];
}

export interface OptimizerWinner {
  params: StrategyParams;
  metrics: StrategyMetrics;
  adoptedAt: number;
}

export interface AutoDeployState {
  enabled: boolean;
  thresholds: AutoDeployThresholds;
  optimizerWinners: {
    longWinner?: OptimizerWinner;
    shortWinner?: OptimizerWinner;
  };
  eligible: {
    long: boolean;
    short: boolean;
    longReasons: string[];
    shortReasons: string[];
  };
  active: {
    long?: ActiveStrategy;
    short?: ActiveStrategy;
  };
  history: DeploymentHistoryEntry[];
  lastEvaluatedAt: number | null;
}

const DEFAULT_THRESHOLDS: AutoDeployThresholds = {
  winRateMin: 0.5,
  tradesMin: 20,
  maxDDMax: 0.30,
  feesRatioMax: 0.30,
  scoreMin: 0,
};

let autoDeploySettings: AutoDeploySettings = {
  enabled: false,
  thresholds: { ...DEFAULT_THRESHOLDS },
  active: {},
  history: [],
  lastEvaluatedAt: null,
};

let intelRuntime: IntelRuntimeParams = {};

let evaluationTimer: ReturnType<typeof setInterval> | null = null;
let adoptedParamsRef: { LONG: OptimizerWinner | null; SHORT: OptimizerWinner | null } | null = null;

function generateVersionId(): string {
  const timestamp = Date.now().toString(36);
  const hash = crypto.randomBytes(4).toString("hex");
  return `${timestamp}-${hash}`;
}

function checkEligibility(metrics: StrategyMetrics, thresholds: AutoDeployThresholds): EligibilityResult {
  const reasons: string[] = [];
  
  if (metrics.winRate < thresholds.winRateMin) {
    reasons.push(`Win rate ${(metrics.winRate * 100).toFixed(1)}% < ${(thresholds.winRateMin * 100).toFixed(0)}% minimum`);
  }
  
  if (metrics.trades < thresholds.tradesMin) {
    reasons.push(`Trades ${metrics.trades} < ${thresholds.tradesMin} minimum`);
  }
  
  if (metrics.maxDDPct / 100 > thresholds.maxDDMax) {
    reasons.push(`Max DD ${metrics.maxDDPct.toFixed(1)}% > ${(thresholds.maxDDMax * 100).toFixed(0)}% maximum`);
  }
  
  if (metrics.feesRatio > thresholds.feesRatioMax) {
    reasons.push(`Fees ratio ${(metrics.feesRatio * 100).toFixed(1)}% > ${(thresholds.feesRatioMax * 100).toFixed(0)}% maximum`);
  }
  
  if (metrics.score < thresholds.scoreMin) {
    reasons.push(`Score ${metrics.score.toFixed(2)} < ${thresholds.scoreMin} minimum`);
  }
  
  return {
    eligible: reasons.length === 0,
    reasons: reasons.length === 0 ? ["All thresholds passed"] : reasons,
  };
}

export function setAdoptedParamsRef(ref: { LONG: any; SHORT: any }) {
  adoptedParamsRef = ref;
}

export function getAutoDeployState(): AutoDeployState {
  const longWinner = adoptedParamsRef?.LONG || null;
  const shortWinner = adoptedParamsRef?.SHORT || null;
  
  const longEligibility = longWinner 
    ? checkEligibility(longWinner.metrics, autoDeploySettings.thresholds)
    : { eligible: false, reasons: ["No LONG winner from optimizer"] };
    
  const shortEligibility = shortWinner
    ? checkEligibility(shortWinner.metrics, autoDeploySettings.thresholds)
    : { eligible: false, reasons: ["No SHORT winner from optimizer"] };
  
  return {
    enabled: autoDeploySettings.enabled,
    thresholds: autoDeploySettings.thresholds,
    optimizerWinners: {
      longWinner: longWinner || undefined,
      shortWinner: shortWinner || undefined,
    },
    eligible: {
      long: longEligibility.eligible,
      short: shortEligibility.eligible,
      longReasons: longEligibility.reasons,
      shortReasons: shortEligibility.reasons,
    },
    active: autoDeploySettings.active,
    history: autoDeploySettings.history.slice(-20),
    lastEvaluatedAt: autoDeploySettings.lastEvaluatedAt,
  };
}

export function toggleAutoDeploy(enabled: boolean): AutoDeployState {
  autoDeploySettings.enabled = enabled;
  
  if (enabled && !evaluationTimer) {
    startEvaluationTimer();
  } else if (!enabled && evaluationTimer) {
    stopEvaluationTimer();
  }
  
  console.log(`[AUTODEPLOY] Auto-deploy ${enabled ? "ENABLED" : "DISABLED"}`);
  
  return getAutoDeployState();
}

export function evaluate(): AutoDeployState {
  const now = Date.now();
  autoDeploySettings.lastEvaluatedAt = now;
  
  const longWinner = adoptedParamsRef?.LONG || null;
  const shortWinner = adoptedParamsRef?.SHORT || null;
  
  if (!autoDeploySettings.enabled) {
    console.log("[AUTODEPLOY] Evaluate called but auto-deploy is disabled");
    return getAutoDeployState();
  }
  
  if (longWinner) {
    const eligibility = checkEligibility(longWinner.metrics, autoDeploySettings.thresholds);
    
    if (eligibility.eligible) {
      const currentActive = autoDeploySettings.active.long;
      
      if (!currentActive || longWinner.adoptedAt > currentActive.adoptedAt) {
        const versionId = generateVersionId();
        
        const newActive: ActiveStrategy = {
          params: longWinner.params,
          metrics: longWinner.metrics,
          source: "optimizer",
          adoptedAt: longWinner.adoptedAt,
          versionId,
        };
        
        autoDeploySettings.active.long = newActive;
        intelRuntime.longParams = longWinner.params;
        
        autoDeploySettings.history.push({
          side: "LONG",
          params: longWinner.params,
          metrics: longWinner.metrics,
          adoptedAt: longWinner.adoptedAt,
          versionId,
        });
        
        console.log(`[AUTODEPLOY] Deployed LONG strategy v${versionId}, WR=${(longWinner.metrics.winRate * 100).toFixed(1)}%`);
      } else {
        console.log("[AUTODEPLOY] LONG winner is older than current active, skipping");
      }
    } else {
      console.log(`[AUTODEPLOY] LONG not eligible: ${eligibility.reasons.join(", ")}`);
    }
  }
  
  if (shortWinner) {
    const eligibility = checkEligibility(shortWinner.metrics, autoDeploySettings.thresholds);
    
    if (eligibility.eligible) {
      const currentActive = autoDeploySettings.active.short;
      
      if (!currentActive || shortWinner.adoptedAt > currentActive.adoptedAt) {
        const versionId = generateVersionId();
        
        const newActive: ActiveStrategy = {
          params: shortWinner.params,
          metrics: shortWinner.metrics,
          source: "optimizer",
          adoptedAt: shortWinner.adoptedAt,
          versionId,
        };
        
        autoDeploySettings.active.short = newActive;
        intelRuntime.shortParams = shortWinner.params;
        
        autoDeploySettings.history.push({
          side: "SHORT",
          params: shortWinner.params,
          metrics: shortWinner.metrics,
          adoptedAt: shortWinner.adoptedAt,
          versionId,
        });
        
        console.log(`[AUTODEPLOY] Deployed SHORT strategy v${versionId}, WR=${(shortWinner.metrics.winRate * 100).toFixed(1)}%`);
      } else {
        console.log("[AUTODEPLOY] SHORT winner is older than current active, skipping");
      }
    } else {
      console.log(`[AUTODEPLOY] SHORT not eligible: ${eligibility.reasons.join(", ")}`);
    }
  }
  
  return getAutoDeployState();
}

export function revert(): AutoDeployState {
  autoDeploySettings.active = {};
  intelRuntime = {};
  
  console.log("[AUTODEPLOY] Reverted to no deployed strategies");
  
  return getAutoDeployState();
}

export function updateThresholds(newThresholds: Partial<AutoDeployThresholds>): AutoDeployState {
  autoDeploySettings.thresholds = {
    ...autoDeploySettings.thresholds,
    ...newThresholds,
  };
  
  console.log("[AUTODEPLOY] Updated thresholds:", autoDeploySettings.thresholds);
  
  return getAutoDeployState();
}

export function getIntelRuntime(): IntelRuntimeParams {
  return intelRuntime;
}

function startEvaluationTimer() {
  if (evaluationTimer) return;
  
  evaluationTimer = setInterval(() => {
    if (autoDeploySettings.enabled) {
      console.log("[AUTODEPLOY] Running scheduled evaluation...");
      evaluate();
    }
  }, 60000);
  
  console.log("[AUTODEPLOY] Started evaluation timer (60s interval)");
}

function stopEvaluationTimer() {
  if (evaluationTimer) {
    clearInterval(evaluationTimer);
    evaluationTimer = null;
    console.log("[AUTODEPLOY] Stopped evaluation timer");
  }
}

export function initializeAutoDeploy() {
  console.log("[AUTODEPLOY] Initialized (default OFF)");
}
