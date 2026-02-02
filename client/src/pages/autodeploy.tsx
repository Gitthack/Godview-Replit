import { useState, useEffect } from "react";
import { useQuery, useMutation } from "@tanstack/react-query";
import { queryClient, apiRequest } from "@/lib/queryClient";
import { Card, CardContent, CardHeader, CardTitle, CardDescription } from "@/components/ui/card";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { Badge } from "@/components/ui/badge";
import { Switch } from "@/components/ui/switch";
import { useToast } from "@/hooks/use-toast";
import { 
  Rocket, 
  Power, 
  RefreshCw, 
  Undo2, 
  Settings2, 
  CheckCircle2, 
  XCircle, 
  Clock, 
  TrendingUp, 
  TrendingDown,
  AlertTriangle,
  ChevronDown,
  ChevronRight,
  History
} from "lucide-react";

interface StrategyMetrics {
  returnPct: number;
  maxDDPct: number;
  trades: number;
  winRate: number;
  profitFactor: number;
  feesRatio: number;
  score: number;
}

interface StrategyParams {
  [key: string]: any;
}

interface OptimizerWinner {
  params: StrategyParams;
  metrics: StrategyMetrics;
  adoptedAt: number;
}

interface ActiveStrategy {
  params: StrategyParams;
  metrics: StrategyMetrics;
  source: string;
  adoptedAt: number;
  versionId: string;
}

interface DeploymentHistoryEntry {
  side: "LONG" | "SHORT";
  params: StrategyParams;
  metrics: StrategyMetrics;
  adoptedAt: number;
  versionId: string;
}

interface AutoDeployState {
  enabled: boolean;
  thresholds: {
    winRateMin: number;
    tradesMin: number;
    maxDDMax: number;
    feesRatioMax: number;
    scoreMin: number;
  };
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

function formatTime(timestamp: number | null): string {
  if (!timestamp) return "Never";
  return new Date(timestamp).toLocaleString();
}

function MetricBadge({ label, value, suffix = "", good }: { label: string; value: number | string; suffix?: string; good?: boolean }) {
  return (
    <div className="flex items-center gap-2 text-sm">
      <span className="text-muted-foreground">{label}:</span>
      <Badge variant={good === undefined ? "secondary" : good ? "default" : "destructive"} className="font-mono">
        {typeof value === "number" ? value.toFixed(2) : value}{suffix}
      </Badge>
    </div>
  );
}

function ParamsDisplay({ params, expanded, onToggle }: { params: StrategyParams; expanded: boolean; onToggle: () => void }) {
  return (
    <div className="mt-2">
      <Button variant="ghost" size="sm" onClick={onToggle} className="gap-1 px-2 h-7">
        {expanded ? <ChevronDown className="w-3 h-3" /> : <ChevronRight className="w-3 h-3" />}
        <span className="text-xs">Parameters</span>
      </Button>
      {expanded && (
        <pre className="mt-2 p-3 bg-muted/50 rounded-md text-xs font-mono overflow-x-auto max-h-48 overflow-y-auto">
          {JSON.stringify(params, null, 2)}
        </pre>
      )}
    </div>
  );
}

export default function AutoDeploy() {
  const { toast } = useToast();
  const [expandedLong, setExpandedLong] = useState(false);
  const [expandedShort, setExpandedShort] = useState(false);
  
  const [thresholds, setThresholds] = useState({
    winRateMin: 50,
    tradesMin: 20,
    maxDDMax: 30,
    feesRatioMax: 30,
    scoreMin: 0,
  });

  const { data: state, isLoading, refetch } = useQuery<AutoDeployState>({
    queryKey: ["/api/autodeploy/state"],
    refetchInterval: 8000,
  });

  useEffect(() => {
    if (state?.thresholds) {
      setThresholds({
        winRateMin: state.thresholds.winRateMin * 100,
        tradesMin: state.thresholds.tradesMin,
        maxDDMax: state.thresholds.maxDDMax * 100,
        feesRatioMax: state.thresholds.feesRatioMax * 100,
        scoreMin: state.thresholds.scoreMin,
      });
    }
  }, [state?.thresholds]);

  const toggleMutation = useMutation({
    mutationFn: async (enabled: boolean) => {
      return apiRequest("POST", "/api/autodeploy/toggle", { enabled });
    },
    onSuccess: () => {
      queryClient.invalidateQueries({ queryKey: ["/api/autodeploy/state"] });
      toast({ title: state?.enabled ? "Auto-Deploy Disabled" : "Auto-Deploy Enabled" });
    },
    onError: (error: any) => {
      toast({ title: "Error", description: error.message, variant: "destructive" });
    },
  });

  const evaluateMutation = useMutation({
    mutationFn: async () => {
      return apiRequest("POST", "/api/autodeploy/evaluate");
    },
    onSuccess: () => {
      queryClient.invalidateQueries({ queryKey: ["/api/autodeploy/state"] });
      toast({ title: "Evaluation Complete" });
    },
    onError: (error: any) => {
      toast({ title: "Error", description: error.message, variant: "destructive" });
    },
  });

  const revertMutation = useMutation({
    mutationFn: async () => {
      return apiRequest("POST", "/api/autodeploy/revert");
    },
    onSuccess: () => {
      queryClient.invalidateQueries({ queryKey: ["/api/autodeploy/state"] });
      toast({ title: "Reverted to No Deployed Strategies" });
    },
    onError: (error: any) => {
      toast({ title: "Error", description: error.message, variant: "destructive" });
    },
  });

  const thresholdsMutation = useMutation({
    mutationFn: async () => {
      return apiRequest("POST", "/api/autodeploy/thresholds", {
        winRateMin: thresholds.winRateMin / 100,
        tradesMin: thresholds.tradesMin,
        maxDDMax: thresholds.maxDDMax / 100,
        feesRatioMax: thresholds.feesRatioMax / 100,
        scoreMin: thresholds.scoreMin,
      });
    },
    onSuccess: () => {
      queryClient.invalidateQueries({ queryKey: ["/api/autodeploy/state"] });
      toast({ title: "Thresholds Saved" });
    },
    onError: (error: any) => {
      toast({ title: "Error", description: error.message, variant: "destructive" });
    },
  });

  if (isLoading) {
    return (
      <div className="max-w-7xl mx-auto px-4 md:px-6 py-6">
        <div className="flex items-center justify-center h-64">
          <RefreshCw className="w-8 h-8 animate-spin text-muted-foreground" />
        </div>
      </div>
    );
  }

  const hasActiveLong = !!state?.active.long;
  const hasActiveShort = !!state?.active.short;
  const hasAnyActive = hasActiveLong || hasActiveShort;

  return (
    <div className="max-w-7xl mx-auto px-4 md:px-6 py-6 space-y-6">
      <div className="flex items-center justify-between">
        <div className="flex items-center gap-3">
          <div className="p-2 rounded-lg bg-primary/10">
            <Rocket className="w-6 h-6 text-primary" />
          </div>
          <div>
            <h1 className="text-2xl font-bold">Auto Deploy Dashboard</h1>
            <p className="text-sm text-muted-foreground">Automated strategy deployment for InTeL paper trading</p>
          </div>
        </div>
        <Badge variant="destructive" className="gap-1">
          <AlertTriangle className="w-3 h-3" />
          SIMULATION ONLY
        </Badge>
      </div>

      <div className="grid gap-6 lg:grid-cols-2">
        <Card data-testid="card-control">
          <CardHeader className="pb-3">
            <CardTitle className="flex items-center gap-2 text-lg">
              <Power className="w-5 h-5" />
              Auto-Deploy Control
            </CardTitle>
            <CardDescription>Enable automatic strategy deployment based on optimizer results</CardDescription>
          </CardHeader>
          <CardContent className="space-y-4">
            <div className="flex items-center justify-between p-4 rounded-lg bg-muted/30">
              <div className="flex items-center gap-3">
                <Switch
                  data-testid="switch-autodeploy"
                  checked={state?.enabled || false}
                  onCheckedChange={(checked) => toggleMutation.mutate(checked)}
                  disabled={toggleMutation.isPending}
                />
                <div>
                  <p className="font-medium">{state?.enabled ? "Auto-Deploy ON" : "Auto-Deploy OFF"}</p>
                  {state?.enabled && (
                    <p className="text-xs text-muted-foreground">Evaluating every 60 seconds</p>
                  )}
                </div>
              </div>
              <Badge variant={state?.enabled ? "default" : "secondary"}>
                {state?.enabled ? "ACTIVE" : "INACTIVE"}
              </Badge>
            </div>

            <div className="flex gap-2">
              <Button
                data-testid="button-evaluate"
                onClick={() => evaluateMutation.mutate()}
                disabled={evaluateMutation.isPending}
                className="flex-1"
              >
                <RefreshCw className={`w-4 h-4 mr-2 ${evaluateMutation.isPending ? "animate-spin" : ""}`} />
                Evaluate Now
              </Button>
              <Button
                data-testid="button-revert"
                variant="outline"
                onClick={() => revertMutation.mutate()}
                disabled={revertMutation.isPending || !hasAnyActive}
              >
                <Undo2 className="w-4 h-4 mr-2" />
                Revert
              </Button>
            </div>

            <div className="flex items-center gap-2 text-sm text-muted-foreground">
              <Clock className="w-4 h-4" />
              Last evaluated: {formatTime(state?.lastEvaluatedAt || null)}
            </div>
          </CardContent>
        </Card>

        <Card data-testid="card-thresholds">
          <CardHeader className="pb-3">
            <CardTitle className="flex items-center gap-2 text-lg">
              <Settings2 className="w-5 h-5" />
              Eligibility Thresholds
            </CardTitle>
            <CardDescription>Minimum requirements for auto-deployment</CardDescription>
          </CardHeader>
          <CardContent className="space-y-4">
            <div className="grid grid-cols-2 gap-4">
              <div className="space-y-1.5">
                <Label htmlFor="winRateMin">Win Rate Min (%)</Label>
                <Input
                  id="winRateMin"
                  data-testid="input-winrate-min"
                  type="number"
                  value={thresholds.winRateMin}
                  onChange={(e) => setThresholds(t => ({ ...t, winRateMin: parseFloat(e.target.value) || 0 }))}
                />
              </div>
              <div className="space-y-1.5">
                <Label htmlFor="tradesMin">Trades Min</Label>
                <Input
                  id="tradesMin"
                  data-testid="input-trades-min"
                  type="number"
                  value={thresholds.tradesMin}
                  onChange={(e) => setThresholds(t => ({ ...t, tradesMin: parseInt(e.target.value) || 0 }))}
                />
              </div>
              <div className="space-y-1.5">
                <Label htmlFor="maxDDMax">Max DD Max (%)</Label>
                <Input
                  id="maxDDMax"
                  data-testid="input-maxdd-max"
                  type="number"
                  value={thresholds.maxDDMax}
                  onChange={(e) => setThresholds(t => ({ ...t, maxDDMax: parseFloat(e.target.value) || 0 }))}
                />
              </div>
              <div className="space-y-1.5">
                <Label htmlFor="feesRatioMax">Fees Ratio Max (%)</Label>
                <Input
                  id="feesRatioMax"
                  data-testid="input-fees-max"
                  type="number"
                  value={thresholds.feesRatioMax}
                  onChange={(e) => setThresholds(t => ({ ...t, feesRatioMax: parseFloat(e.target.value) || 0 }))}
                />
              </div>
            </div>
            <div className="space-y-1.5">
              <Label htmlFor="scoreMin">Score Min</Label>
              <Input
                id="scoreMin"
                data-testid="input-score-min"
                type="number"
                value={thresholds.scoreMin}
                onChange={(e) => setThresholds(t => ({ ...t, scoreMin: parseFloat(e.target.value) || 0 }))}
              />
            </div>
            <Button
              data-testid="button-save-thresholds"
              onClick={() => thresholdsMutation.mutate()}
              disabled={thresholdsMutation.isPending}
              className="w-full"
            >
              Save Thresholds
            </Button>
          </CardContent>
        </Card>

        <Card data-testid="card-winners">
          <CardHeader className="pb-3">
            <CardTitle className="flex items-center gap-2 text-lg">
              <TrendingUp className="w-5 h-5 text-green-500" />
              Optimizer Winners
            </CardTitle>
            <CardDescription>Current best strategies from optimizer</CardDescription>
          </CardHeader>
          <CardContent className="space-y-4">
            <div className="space-y-3">
              <div className="flex items-center gap-2">
                <TrendingUp className="w-4 h-4 text-green-500" />
                <span className="font-medium">LONG Winner</span>
                {state?.optimizerWinners.longWinner ? (
                  <Badge variant="secondary" className="ml-auto text-xs">
                    {formatTime(state.optimizerWinners.longWinner.adoptedAt)}
                  </Badge>
                ) : (
                  <Badge variant="outline" className="ml-auto">None</Badge>
                )}
              </div>
              {state?.optimizerWinners.longWinner ? (
                <div className="pl-6 space-y-2">
                  <div className="flex flex-wrap gap-2">
                    <MetricBadge label="WR" value={state.optimizerWinners.longWinner.metrics.winRate * 100} suffix="%" good={state.optimizerWinners.longWinner.metrics.winRate >= 0.5} />
                    <MetricBadge label="DD" value={state.optimizerWinners.longWinner.metrics.maxDDPct} suffix="%" good={state.optimizerWinners.longWinner.metrics.maxDDPct <= 30} />
                    <MetricBadge label="Trades" value={state.optimizerWinners.longWinner.metrics.trades} good={state.optimizerWinners.longWinner.metrics.trades >= 20} />
                    <MetricBadge label="Score" value={state.optimizerWinners.longWinner.metrics.score} good={state.optimizerWinners.longWinner.metrics.score >= 0} />
                  </div>
                  <ParamsDisplay 
                    params={state.optimizerWinners.longWinner.params} 
                    expanded={expandedLong} 
                    onToggle={() => setExpandedLong(!expandedLong)} 
                  />
                </div>
              ) : (
                <p className="pl-6 text-sm text-muted-foreground">No LONG strategy adopted from optimizer</p>
              )}
            </div>

            <div className="border-t pt-4 space-y-3">
              <div className="flex items-center gap-2">
                <TrendingDown className="w-4 h-4 text-red-500" />
                <span className="font-medium">SHORT Winner</span>
                {state?.optimizerWinners.shortWinner ? (
                  <Badge variant="secondary" className="ml-auto text-xs">
                    {formatTime(state.optimizerWinners.shortWinner.adoptedAt)}
                  </Badge>
                ) : (
                  <Badge variant="outline" className="ml-auto">None</Badge>
                )}
              </div>
              {state?.optimizerWinners.shortWinner ? (
                <div className="pl-6 space-y-2">
                  <div className="flex flex-wrap gap-2">
                    <MetricBadge label="WR" value={state.optimizerWinners.shortWinner.metrics.winRate * 100} suffix="%" good={state.optimizerWinners.shortWinner.metrics.winRate >= 0.5} />
                    <MetricBadge label="DD" value={state.optimizerWinners.shortWinner.metrics.maxDDPct} suffix="%" good={state.optimizerWinners.shortWinner.metrics.maxDDPct <= 30} />
                    <MetricBadge label="Trades" value={state.optimizerWinners.shortWinner.metrics.trades} good={state.optimizerWinners.shortWinner.metrics.trades >= 20} />
                    <MetricBadge label="Score" value={state.optimizerWinners.shortWinner.metrics.score} good={state.optimizerWinners.shortWinner.metrics.score >= 0} />
                  </div>
                  <ParamsDisplay 
                    params={state.optimizerWinners.shortWinner.params} 
                    expanded={expandedShort} 
                    onToggle={() => setExpandedShort(!expandedShort)} 
                  />
                </div>
              ) : (
                <p className="pl-6 text-sm text-muted-foreground">No SHORT strategy adopted from optimizer</p>
              )}
            </div>
          </CardContent>
        </Card>

        <Card data-testid="card-eligibility">
          <CardHeader className="pb-3">
            <CardTitle className="flex items-center gap-2 text-lg">
              <CheckCircle2 className="w-5 h-5" />
              Eligibility Status
            </CardTitle>
            <CardDescription>Whether strategies pass threshold requirements</CardDescription>
          </CardHeader>
          <CardContent className="space-y-4">
            <div className="space-y-3">
              <div className="flex items-center gap-2">
                {state?.eligible.long ? (
                  <CheckCircle2 className="w-5 h-5 text-green-500" />
                ) : (
                  <XCircle className="w-5 h-5 text-red-500" />
                )}
                <span className="font-medium">LONG Strategy</span>
                <Badge variant={state?.eligible.long ? "default" : "destructive"} className="ml-auto">
                  {state?.eligible.long ? "ELIGIBLE" : "NOT ELIGIBLE"}
                </Badge>
              </div>
              <div className="pl-7 space-y-1">
                {state?.eligible.longReasons.map((reason, i) => (
                  <p key={i} className={`text-sm ${state.eligible.long ? "text-green-600" : "text-muted-foreground"}`}>
                    {reason}
                  </p>
                ))}
              </div>
            </div>

            <div className="border-t pt-4 space-y-3">
              <div className="flex items-center gap-2">
                {state?.eligible.short ? (
                  <CheckCircle2 className="w-5 h-5 text-green-500" />
                ) : (
                  <XCircle className="w-5 h-5 text-red-500" />
                )}
                <span className="font-medium">SHORT Strategy</span>
                <Badge variant={state?.eligible.short ? "default" : "destructive"} className="ml-auto">
                  {state?.eligible.short ? "ELIGIBLE" : "NOT ELIGIBLE"}
                </Badge>
              </div>
              <div className="pl-7 space-y-1">
                {state?.eligible.shortReasons.map((reason, i) => (
                  <p key={i} className={`text-sm ${state.eligible.short ? "text-green-600" : "text-muted-foreground"}`}>
                    {reason}
                  </p>
                ))}
              </div>
            </div>
          </CardContent>
        </Card>

        <Card data-testid="card-active" className="lg:col-span-2">
          <CardHeader className="pb-3">
            <CardTitle className="flex items-center gap-2 text-lg">
              <Rocket className="w-5 h-5 text-primary" />
              Active Deployed Strategies
            </CardTitle>
            <CardDescription>Currently active strategies in InTeL paper trading</CardDescription>
          </CardHeader>
          <CardContent>
            {!hasAnyActive ? (
              <div className="flex flex-col items-center justify-center py-8 text-muted-foreground">
                <Rocket className="w-12 h-12 mb-3 opacity-30" />
                <p>No strategies currently deployed</p>
                <p className="text-sm">Enable auto-deploy and run evaluation to deploy eligible strategies</p>
              </div>
            ) : (
              <div className="grid gap-4 md:grid-cols-2">
                {hasActiveLong && state?.active.long && (
                  <div className="p-4 rounded-lg border bg-green-500/5 border-green-500/20">
                    <div className="flex items-center justify-between mb-3">
                      <div className="flex items-center gap-2">
                        <TrendingUp className="w-5 h-5 text-green-500" />
                        <span className="font-semibold">LONG</span>
                      </div>
                      <Badge className="bg-green-500">ACTIVE</Badge>
                    </div>
                    <div className="space-y-2 text-sm">
                      <p><span className="text-muted-foreground">Version:</span> {state.active.long.versionId}</p>
                      <p><span className="text-muted-foreground">Deployed:</span> {formatTime(state.active.long.adoptedAt)}</p>
                      <div className="flex flex-wrap gap-2 mt-2">
                        <MetricBadge label="WR" value={state.active.long.metrics.winRate * 100} suffix="%" />
                        <MetricBadge label="Score" value={state.active.long.metrics.score} />
                      </div>
                    </div>
                  </div>
                )}
                {hasActiveShort && state?.active.short && (
                  <div className="p-4 rounded-lg border bg-red-500/5 border-red-500/20">
                    <div className="flex items-center justify-between mb-3">
                      <div className="flex items-center gap-2">
                        <TrendingDown className="w-5 h-5 text-red-500" />
                        <span className="font-semibold">SHORT</span>
                      </div>
                      <Badge className="bg-red-500">ACTIVE</Badge>
                    </div>
                    <div className="space-y-2 text-sm">
                      <p><span className="text-muted-foreground">Version:</span> {state.active.short.versionId}</p>
                      <p><span className="text-muted-foreground">Deployed:</span> {formatTime(state.active.short.adoptedAt)}</p>
                      <div className="flex flex-wrap gap-2 mt-2">
                        <MetricBadge label="WR" value={state.active.short.metrics.winRate * 100} suffix="%" />
                        <MetricBadge label="Score" value={state.active.short.metrics.score} />
                      </div>
                    </div>
                  </div>
                )}
              </div>
            )}
          </CardContent>
        </Card>

        <Card data-testid="card-history" className="lg:col-span-2">
          <CardHeader className="pb-3">
            <CardTitle className="flex items-center gap-2 text-lg">
              <History className="w-5 h-5" />
              Deployment History
            </CardTitle>
            <CardDescription>Recent strategy deployments (last 20)</CardDescription>
          </CardHeader>
          <CardContent>
            {!state?.history.length ? (
              <p className="text-sm text-muted-foreground text-center py-4">No deployment history yet</p>
            ) : (
              <div className="overflow-x-auto">
                <table className="w-full text-sm">
                  <thead>
                    <tr className="border-b">
                      <th className="text-left py-2 px-2 font-medium">Side</th>
                      <th className="text-left py-2 px-2 font-medium">Version</th>
                      <th className="text-right py-2 px-2 font-medium">Win Rate</th>
                      <th className="text-right py-2 px-2 font-medium">Max DD</th>
                      <th className="text-right py-2 px-2 font-medium">Trades</th>
                      <th className="text-right py-2 px-2 font-medium">Score</th>
                      <th className="text-right py-2 px-2 font-medium">Deployed At</th>
                    </tr>
                  </thead>
                  <tbody>
                    {state.history.slice().reverse().map((entry, i) => (
                      <tr key={entry.versionId + i} className="border-b border-border/50 hover:bg-muted/30">
                        <td className="py-2 px-2">
                          <Badge variant={entry.side === "LONG" ? "default" : "destructive"} className="text-xs">
                            {entry.side}
                          </Badge>
                        </td>
                        <td className="py-2 px-2 font-mono text-xs">{entry.versionId}</td>
                        <td className="py-2 px-2 text-right font-mono">{(entry.metrics.winRate * 100).toFixed(1)}%</td>
                        <td className="py-2 px-2 text-right font-mono">{entry.metrics.maxDDPct.toFixed(1)}%</td>
                        <td className="py-2 px-2 text-right font-mono">{entry.metrics.trades}</td>
                        <td className="py-2 px-2 text-right font-mono">{entry.metrics.score.toFixed(2)}</td>
                        <td className="py-2 px-2 text-right text-muted-foreground">{formatTime(entry.adoptedAt)}</td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              </div>
            )}
          </CardContent>
        </Card>
      </div>
    </div>
  );
}
