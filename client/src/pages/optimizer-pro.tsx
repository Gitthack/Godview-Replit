import { useState, useEffect, useRef } from "react";
import { useQuery, useMutation } from "@tanstack/react-query";
import { Card, CardContent, CardHeader, CardTitle } from "@/components/ui/card";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from "@/components/ui/select";
import { Progress } from "@/components/ui/progress";
import { ScrollArea } from "@/components/ui/scroll-area";
import { PageHeader } from "@/components/ui/page-header";
import { PageContainer } from "@/components/ui/page-container";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { Switch } from "@/components/ui/switch";
import { useToast } from "@/hooks/use-toast";
import { Separator } from "@/components/ui/separator";
import {
  Sheet,
  SheetContent,
  SheetDescription,
  SheetHeader,
  SheetTitle,
} from "@/components/ui/sheet";
import { 
  Settings2, Play, Activity, Target, BarChart3, CheckCircle2, XCircle, Loader2,
  AlertTriangle, Database, Server, Zap, Clock, Shield, TrendingUp, DollarSign,
  FileCheck, Rocket, FlaskConical, ChevronDown, ShieldAlert
} from "lucide-react";
import { apiRequest } from "@/lib/queryClient";
import type { 
  OptimizerProJobState, 
  OptimizerProResult, 
  OptimizerProStats,
  PriceMode,
  StrategyPackage,
  ValidationReport,
  ProCostBreakdown,
  HardGuardStats
} from "@shared/schema";
import {
  Collapsible,
  CollapsibleContent,
  CollapsibleTrigger,
} from "@/components/ui/collapsible";

const STAGE_LABELS: Record<string, string> = {
  fetching_symbols: "Stage 0: Fetching Symbols",
  fetching_klines: "Stage 0: Fetching Klines",
  running_backtest: "Running Optimization",
  scoring: "Scoring Results",
  done: "Complete",
  error: "Error",
};

export default function OptimizerPro() {
  const { toast } = useToast();
  const [side, setSide] = useState<"LONG" | "SHORT">("LONG");
  const [days, setDays] = useState(60);
  const [topK, setTopK] = useState(20);
  const [numCandidates, setNumCandidates] = useState(40);
  const [trainDays, setTrainDays] = useState(30);
  const [testDays, setTestDays] = useState(7);
  const [stepDays, setStepDays] = useState(7);
  
  const [priceMode, setPriceMode] = useState<PriceMode>("NEXT_OPEN");
  const [feeRate, setFeeRate] = useState(0.0004);
  const [slippageBase, setSlippageBase] = useState(2);
  const [slippageK, setSlippageK] = useState(0.5);
  const [includeFunding, setIncludeFunding] = useState(false);
  const [fundingMode, setFundingMode] = useState<"HISTORICAL" | "APPROXIMATE">("APPROXIMATE");
  
  const [minTrades, setMinTrades] = useState(10);
  const [maxDrawdown, setMaxDrawdown] = useState(20);
  const [minWinRate, setMinWinRate] = useState(45);
  const [minScore, setMinScore] = useState(5);
  const [maxFeesRatio, setMaxFeesRatio] = useState(0.15);
  
  const [initialEquity, setInitialEquity] = useState(1000);
  const [leverage, setLeverage] = useState(3);
  const [riskPerTrade, setRiskPerTrade] = useState(1.0);
  const [maxOpenPositions, setMaxOpenPositions] = useState(1);
  
  const [autoDeployEnabled, setAutoDeployEnabled] = useState(false);
  
  const [activeJobId, setActiveJobId] = useState<string | null>(null);
  const [logs, setLogs] = useState<string[]>([]);
  const [runStats, setRunStats] = useState<OptimizerProStats | null>(null);
  const [streamedResults, setStreamedResults] = useState<OptimizerProResult[]>([]);
  const [selectedResult, setSelectedResult] = useState<OptimizerProResult | null>(null);
  const [drawerOpen, setDrawerOpen] = useState(false);
  const eventSourceRef = useRef<EventSource | null>(null);

  const { data: jobState, refetch: refetchJob } = useQuery<OptimizerProJobState | null>({
    queryKey: ["/api/optimizer_pro/status", activeJobId],
    queryFn: async () => {
      if (!activeJobId) return null;
      const res = await fetch(`/api/optimizer_pro/status/${activeJobId}`);
      if (!res.ok) return null;
      return res.json();
    },
    enabled: !!activeJobId,
    refetchInterval: activeJobId ? 2000 : false,
  });

  const { data: deployedStrategy } = useQuery<StrategyPackage | null>({
    queryKey: ["/api/optimizer_pro/deployed"],
    refetchInterval: 30000,
  });

  const startMutation = useMutation({
    mutationFn: async () => {
      const payload = {
        side,
        days,
        topK,
        interval: "30m",
        numCandidates,
        walkforward: { trainDays, testDays, stepDays },
        priceMode,
        costModel: {
          feeRate,
          slippageBase,
          slippageK,
          includeFunding,
          fundingMode,
        },
        thresholds: {
          minTrades: minTrades || 10,
          maxDrawdownPct: maxDrawdown || 20,
          minWinRate: (minWinRate || 45) / 100,
          minScore: minScore || 5,
          maxFeesRatio: maxFeesRatio || 0.15,
          minStability: 2,
          maxOverfitRatio: 2,
        },
        accountConfig: {
          initialEquityUSDT: initialEquity || 1000,
          leverage: leverage || 3,
          positionSizingMode: "RISK_PCT",
          riskPerTrade: riskPerTrade || 1,
          marginPerTradeUSDT: 100,
          maxMarginUsePct: 0.9,
          maxOpenPositions: maxOpenPositions || 1,
        },
      };
      console.log("[OptimizerPro] Starting with payload:", JSON.stringify(payload, null, 2));
      const res = await apiRequest("POST", "/api/optimizer_pro/start", payload);
      return res.json();
    },
    onSuccess: (data) => {
      setActiveJobId(data.jobId);
      setLogs([]);
      setStreamedResults([]);
      setRunStats(null);
      toast({ title: "Optimizer Pro Started", description: `Job ID: ${data.jobId.slice(0, 8)}...` });
    },
    onError: (error: any) => {
      toast({ title: "Failed to start", description: error.message, variant: "destructive" });
    },
  });

  const deployMutation = useMutation({
    mutationFn: async (jobId: string) => {
      const res = await apiRequest("POST", `/api/optimizer_pro/deploy/${jobId}`);
      return res.json();
    },
    onSuccess: () => {
      toast({ title: "Strategy Deployed", description: "Strategy is now active in paper trading" });
    },
    onError: (error: any) => {
      toast({ title: "Deploy Failed", description: error.message, variant: "destructive" });
    },
  });

  useEffect(() => {
    if (!activeJobId) return;

    const eventSource = new EventSource(`/api/optimizer_pro/stream/${activeJobId}`);
    eventSourceRef.current = eventSource;

    eventSource.onmessage = (event) => {
      try {
        const data = JSON.parse(event.data);

        if (data.type === "progress") {
          if (data.log) {
            setLogs((prev) => [...prev.slice(-50), data.log]);
          }
        } else if (data.type === "stats") {
          setRunStats(data.stats);
        } else if (data.type === "result") {
          setStreamedResults((prev) => {
            const existing = prev.find((r) => r.rank === data.result.rank);
            if (existing) return prev;
            return [...prev, data.result].sort((a, b) => a.rank - b.rank);
          });
        }
      } catch (e) {
        console.error("SSE parse error:", e);
      }
    };

    eventSource.onerror = () => {
      eventSource.close();
    };

    return () => {
      eventSource.close();
    };
  }, [activeJobId]);

  const isRunning = jobState?.status === "running";
  const progress = jobState?.progress || 0;
  const stage = jobState?.stage || "pending";
  const results = jobState?.results || streamedResults;
  const flaggedResults = jobState?.flaggedResults || [];
  const hardGuardStats = jobState?.hardGuardStats;
  const [showFlagged, setShowFlagged] = useState(false);

  const openResultDetail = (result: OptimizerProResult) => {
    setSelectedResult(result);
    setDrawerOpen(true);
  };

  return (
    <PageContainer>
      <PageHeader
        icon={FlaskConical}
        title="Strategy Optimizer Pro"
        subtitle="Two-stage optimization with anti-overfitting validation"
        badge={{ text: side, variant: side === "LONG" ? "default" : "danger" }}
      />

      {deployedStrategy && (
        <Card className="mb-4 border-green-500/50 bg-green-500/10">
          <CardContent className="pt-4">
            <div className="flex items-center gap-2">
              <Rocket className="h-5 w-5 text-green-500" />
              <span className="font-semibold text-green-500">DEPLOYED</span>
              <Badge variant="outline" className="ml-2">{deployedStrategy.side}</Badge>
              <span className="text-sm text-muted-foreground ml-auto">
                Score: {deployedStrategy.metrics.score.toFixed(2)}
              </span>
            </div>
          </CardContent>
        </Card>
      )}

      <div className="grid gap-4 md:grid-cols-2">
        <Card>
          <CardHeader className="pb-2">
            <CardTitle className="text-sm flex items-center gap-2">
              <Settings2 className="h-4 w-4" />
              Configuration
            </CardTitle>
          </CardHeader>
          <CardContent className="space-y-4">
            <div className="grid grid-cols-2 gap-4">
              <div>
                <Label htmlFor="side">Side</Label>
                <Select value={side} onValueChange={(v) => setSide(v as "LONG" | "SHORT")}>
                  <SelectTrigger id="side" data-testid="select-pro-side">
                    <SelectValue />
                  </SelectTrigger>
                  <SelectContent>
                    <SelectItem value="LONG">LONG</SelectItem>
                    <SelectItem value="SHORT">SHORT</SelectItem>
                  </SelectContent>
                </Select>
              </div>
              <div>
                <Label htmlFor="days">Data Days</Label>
                <Input
                  id="days"
                  type="number"
                  value={days}
                  onChange={(e) => setDays(parseInt(e.target.value) || 60)}
                  data-testid="input-pro-days"
                />
              </div>
            </div>

            <div className="grid grid-cols-3 gap-2">
              <div>
                <Label htmlFor="topK" className="text-xs">Top K</Label>
                <Input
                  id="topK"
                  type="number"
                  value={topK}
                  onChange={(e) => setTopK(parseInt(e.target.value) || 20)}
                  data-testid="input-pro-topk"
                />
              </div>
              <div>
                <Label htmlFor="candidates" className="text-xs">Candidates</Label>
                <Input
                  id="candidates"
                  type="number"
                  value={numCandidates}
                  onChange={(e) => setNumCandidates(parseInt(e.target.value) || 40)}
                  data-testid="input-pro-candidates"
                />
              </div>
              <div>
                <Label htmlFor="priceMode" className="text-xs">Price Mode</Label>
                <Select value={priceMode} onValueChange={(v) => setPriceMode(v as PriceMode)}>
                  <SelectTrigger id="priceMode" data-testid="select-pro-pricemode">
                    <SelectValue />
                  </SelectTrigger>
                  <SelectContent>
                    <SelectItem value="NEXT_OPEN">Next Open</SelectItem>
                    <SelectItem value="MARK_PRICE">Mark Price</SelectItem>
                  </SelectContent>
                </Select>
              </div>
            </div>

            <Separator />

            <div className="space-y-2">
              <Label className="text-xs font-semibold">Walk-Forward</Label>
              <div className="grid grid-cols-3 gap-2">
                <div>
                  <Label htmlFor="trainDays" className="text-xs">Train</Label>
                  <Input
                    id="trainDays"
                    type="number"
                    value={trainDays}
                    onChange={(e) => setTrainDays(parseInt(e.target.value) || 30)}
                  />
                </div>
                <div>
                  <Label htmlFor="testDays" className="text-xs">Test</Label>
                  <Input
                    id="testDays"
                    type="number"
                    value={testDays}
                    onChange={(e) => setTestDays(parseInt(e.target.value) || 7)}
                  />
                </div>
                <div>
                  <Label htmlFor="stepDays" className="text-xs">Step</Label>
                  <Input
                    id="stepDays"
                    type="number"
                    value={stepDays}
                    onChange={(e) => setStepDays(parseInt(e.target.value) || 7)}
                  />
                </div>
              </div>
            </div>
          </CardContent>
        </Card>

        <Card>
          <CardHeader className="pb-2">
            <CardTitle className="text-sm flex items-center gap-2">
              <DollarSign className="h-4 w-4" />
              Cost Model
            </CardTitle>
          </CardHeader>
          <CardContent className="space-y-4">
            <div className="grid grid-cols-3 gap-2">
              <div>
                <Label htmlFor="feeRate" className="text-xs">Fee Rate</Label>
                <Input
                  id="feeRate"
                  type="number"
                  step="0.0001"
                  value={feeRate}
                  onChange={(e) => setFeeRate(parseFloat(e.target.value) || 0.0004)}
                  data-testid="input-pro-fee"
                />
              </div>
              <div>
                <Label htmlFor="slipBase" className="text-xs">Slip Base (bps)</Label>
                <Input
                  id="slipBase"
                  type="number"
                  value={slippageBase}
                  onChange={(e) => setSlippageBase(parseInt(e.target.value) || 2)}
                  data-testid="input-pro-slipbase"
                />
              </div>
              <div>
                <Label htmlFor="slipK" className="text-xs">Slip K</Label>
                <Input
                  id="slipK"
                  type="number"
                  step="0.1"
                  value={slippageK}
                  onChange={(e) => setSlippageK(parseFloat(e.target.value) || 0.5)}
                  data-testid="input-pro-slipk"
                />
              </div>
            </div>

            <div className="flex items-center justify-between">
              <div className="flex items-center gap-2">
                <Switch
                  id="funding"
                  checked={includeFunding}
                  onCheckedChange={setIncludeFunding}
                  data-testid="switch-pro-funding"
                />
                <Label htmlFor="funding" className="text-sm">Include Funding</Label>
              </div>
              {includeFunding && (
                <Select value={fundingMode} onValueChange={(v) => setFundingMode(v as any)}>
                  <SelectTrigger className="w-32">
                    <SelectValue />
                  </SelectTrigger>
                  <SelectContent>
                    <SelectItem value="HISTORICAL">Historical</SelectItem>
                    <SelectItem value="APPROXIMATE">Approximate</SelectItem>
                  </SelectContent>
                </Select>
              )}
            </div>

            <Separator />

            <div className="space-y-2">
              <Label className="text-xs font-semibold">Account</Label>
              <div className="grid grid-cols-4 gap-2">
                <div>
                  <Label htmlFor="equity" className="text-xs">Equity</Label>
                  <Input
                    id="equity"
                    type="number"
                    value={initialEquity}
                    onChange={(e) => setInitialEquity(parseInt(e.target.value) || 1000)}
                  />
                </div>
                <div>
                  <Label htmlFor="leverage" className="text-xs">Leverage</Label>
                  <Input
                    id="leverage"
                    type="number"
                    value={leverage}
                    onChange={(e) => setLeverage(parseInt(e.target.value) || 3)}
                  />
                </div>
                <div>
                  <Label htmlFor="risk" className="text-xs">Risk %</Label>
                  <Input
                    id="risk"
                    type="number"
                    step="0.1"
                    value={riskPerTrade}
                    onChange={(e) => setRiskPerTrade(parseFloat(e.target.value) || 1)}
                  />
                </div>
                <div>
                  <Label htmlFor="maxPos" className="text-xs">Max Pos</Label>
                  <Input
                    id="maxPos"
                    type="number"
                    value={maxOpenPositions}
                    onChange={(e) => setMaxOpenPositions(parseInt(e.target.value) || 1)}
                  />
                </div>
              </div>
            </div>
          </CardContent>
        </Card>
      </div>

      <Card className="mt-4">
        <CardHeader className="pb-2">
          <CardTitle className="text-sm flex items-center gap-2">
            <Shield className="h-4 w-4" />
            Validation Thresholds
          </CardTitle>
        </CardHeader>
        <CardContent>
          <div className="grid grid-cols-5 gap-2">
            <div>
              <Label htmlFor="minTrades" className="text-xs">Min Trades</Label>
              <Input
                id="minTrades"
                type="number"
                value={minTrades}
                onChange={(e) => setMinTrades(parseInt(e.target.value) || 10)}
                data-testid="input-pro-mintrades"
              />
            </div>
            <div>
              <Label htmlFor="maxDD" className="text-xs">Max DD % (5-50)</Label>
              <Input
                id="maxDD"
                type="number"
                min={5}
                max={50}
                value={maxDrawdown}
                onChange={(e) => setMaxDrawdown(Math.max(5, Math.min(50, parseInt(e.target.value) || 20)))}
                data-testid="input-pro-maxdd"
              />
            </div>
            <div>
              <Label htmlFor="minWR" className="text-xs">Min WR %</Label>
              <Input
                id="minWR"
                type="number"
                value={minWinRate}
                onChange={(e) => setMinWinRate(parseInt(e.target.value) || 45)}
                data-testid="input-pro-minwr"
              />
            </div>
            <div>
              <Label htmlFor="minScore" className="text-xs">Min Score</Label>
              <Input
                id="minScore"
                type="number"
                value={minScore}
                onChange={(e) => setMinScore(parseInt(e.target.value) || 5)}
                data-testid="input-pro-minscore"
              />
            </div>
            <div>
              <Label htmlFor="maxFees" className="text-xs">Max Fees %</Label>
              <Input
                id="maxFees"
                type="number"
                step="0.01"
                value={maxFeesRatio}
                onChange={(e) => setMaxFeesRatio(parseFloat(e.target.value) || 0.15)}
                data-testid="input-pro-maxfees"
              />
            </div>
          </div>

          <div className="flex items-center justify-between mt-4 pt-4 border-t">
            <div className="flex items-center gap-2">
              <Switch
                id="autoDeploy"
                checked={autoDeployEnabled}
                onCheckedChange={setAutoDeployEnabled}
                data-testid="switch-pro-autodeploy"
              />
              <Label htmlFor="autoDeploy" className="text-sm font-medium">
                Auto-Deploy (Paper Only)
              </Label>
            </div>
            <Button
              onClick={() => startMutation.mutate()}
              disabled={isRunning || startMutation.isPending}
              data-testid="button-start-pro"
            >
              {isRunning || startMutation.isPending ? (
                <Loader2 className="h-4 w-4 mr-2 animate-spin" />
              ) : (
                <Play className="h-4 w-4 mr-2" />
              )}
              {isRunning ? "Running..." : "Start Optimization"}
            </Button>
          </div>
        </CardContent>
      </Card>

      {activeJobId && (
        <Card className="mt-4">
          <CardHeader className="pb-2">
            <CardTitle className="text-sm flex items-center gap-2">
              <Activity className="h-4 w-4" />
              Progress
              <Badge variant="outline" className="ml-2">
                {STAGE_LABELS[stage] || stage}
              </Badge>
            </CardTitle>
          </CardHeader>
          <CardContent>
            <Progress value={progress} className="h-2 mb-4" />
            
            {runStats && (
              <div className="grid grid-cols-5 gap-2 text-xs mb-4">
                <div className="bg-muted p-2 rounded text-center">
                  <Database className="h-3 w-3 mx-auto mb-1" />
                  <div className="font-mono">{runStats.cacheHits}</div>
                  <div className="text-muted-foreground">Cache</div>
                </div>
                <div className="bg-muted p-2 rounded text-center">
                  <Server className="h-3 w-3 mx-auto mb-1" />
                  <div className="font-mono">{runStats.diskHits}</div>
                  <div className="text-muted-foreground">Disk</div>
                </div>
                <div className="bg-muted p-2 rounded text-center">
                  <Zap className="h-3 w-3 mx-auto mb-1" />
                  <div className="font-mono">{runStats.apiFetches}</div>
                  <div className="text-muted-foreground">API</div>
                </div>
                <div className="bg-muted p-2 rounded text-center">
                  <AlertTriangle className="h-3 w-3 mx-auto mb-1" />
                  <div className="font-mono">{runStats.retries429}</div>
                  <div className="text-muted-foreground">429s</div>
                </div>
                <div className="bg-muted p-2 rounded text-center">
                  <Clock className="h-3 w-3 mx-auto mb-1" />
                  <div className="font-mono">{runStats.avgFetchTimeMs.toFixed(0)}ms</div>
                  <div className="text-muted-foreground">Avg</div>
                </div>
              </div>
            )}

            <ScrollArea className="h-24 bg-muted/50 rounded p-2">
              {logs.map((log, i) => (
                <div key={i} className="text-xs font-mono text-muted-foreground">
                  {log}
                </div>
              ))}
            </ScrollArea>
          </CardContent>
        </Card>
      )}

      {results.length > 0 && (
        <Card className="mt-4">
          <CardHeader className="pb-2">
            <CardTitle className="text-sm flex items-center gap-2">
              <BarChart3 className="h-4 w-4" />
              Top Results
            </CardTitle>
          </CardHeader>
          <CardContent>
            <div className="overflow-x-auto">
              <table className="w-full text-xs">
                <thead>
                  <tr className="border-b">
                    <th className="text-left p-2">Rank</th>
                    <th className="text-right p-2">Score</th>
                    <th className="text-right p-2">Return%</th>
                    <th className="text-right p-2">MaxDD%</th>
                    <th className="text-right p-2">Trades</th>
                    <th className="text-right p-2">WR%</th>
                    <th className="text-right p-2">PF</th>
                    <th className="text-center p-2">Holdout</th>
                    <th className="text-center p-2">Robust</th>
                    <th className="text-center p-2">Deploy</th>
                    <th className="text-center p-2">Action</th>
                  </tr>
                </thead>
                <tbody>
                  {results.slice(0, 10).map((result) => (
                    <tr
                      key={result.rank}
                      className="border-b hover:bg-muted/50 cursor-pointer"
                      onClick={() => openResultDetail(result)}
                      data-testid={`row-result-${result.rank}`}
                    >
                      <td className="p-2 font-mono">#{result.rank}</td>
                      <td className="p-2 text-right font-mono">
                        {result.metrics.score.toFixed(2)}
                      </td>
                      <td className={`p-2 text-right font-mono ${result.metrics.netReturnPct >= 0 ? "text-green-500" : "text-red-500"}`}>
                        {result.metrics.netReturnPct.toFixed(2)}%
                      </td>
                      <td className="p-2 text-right font-mono text-red-400">
                        {result.metrics.maxDDPct.toFixed(2)}%
                      </td>
                      <td className="p-2 text-right font-mono">
                        {result.metrics.trades}
                      </td>
                      <td className="p-2 text-right font-mono">
                        {result.metrics.winRate.toFixed(1)}%
                      </td>
                      <td className="p-2 text-right font-mono">
                        {result.metrics.profitFactor.toFixed(2)}
                      </td>
                      <td className="p-2 text-center">
                        {result.validationReport.minTrades.passed ? (
                          <CheckCircle2 className="h-4 w-4 text-green-500 inline" />
                        ) : (
                          <XCircle className="h-4 w-4 text-red-500 inline" />
                        )}
                      </td>
                      <td className="p-2 text-center">
                        {result.validationReport.overfitRatio.passed ? (
                          <CheckCircle2 className="h-4 w-4 text-green-500 inline" />
                        ) : (
                          <XCircle className="h-4 w-4 text-red-500 inline" />
                        )}
                      </td>
                      <td className="p-2 text-center">
                        <Badge variant={result.validationReport.passed ? "default" : "secondary"}>
                          {result.validationReport.recommendation}
                        </Badge>
                      </td>
                      <td className="p-2 text-center">
                        {result.validationReport.passed && (
                          <Button
                            size="sm"
                            variant="outline"
                            onClick={(e) => {
                              e.stopPropagation();
                              if (activeJobId) deployMutation.mutate(activeJobId);
                            }}
                            disabled={deployMutation.isPending}
                            data-testid={`button-deploy-${result.rank}`}
                          >
                            <Rocket className="h-3 w-3" />
                          </Button>
                        )}
                      </td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          </CardContent>
        </Card>
      )}

      {/* Hard Guard Stats Summary */}
      {hardGuardStats && (
        <div className="mt-4 flex items-center gap-4 text-sm">
          <div className="flex items-center gap-2">
            <Shield className="h-4 w-4 text-green-500" />
            <span>{hardGuardStats.okCount} passed</span>
          </div>
          <div className="flex items-center gap-2">
            <ShieldAlert className="h-4 w-4 text-yellow-500" />
            <span>{hardGuardStats.flaggedCount} flagged</span>
          </div>
        </div>
      )}

      {/* Flagged Results Section */}
      {flaggedResults.length > 0 && (
        <Collapsible open={showFlagged} onOpenChange={setShowFlagged} className="mt-4">
          <Card>
            <CollapsibleTrigger asChild>
              <CardHeader className="pb-2 cursor-pointer hover-elevate">
                <CardTitle className="text-sm flex items-center gap-2">
                  <ShieldAlert className="h-4 w-4 text-yellow-500" />
                  Flagged Results ({flaggedResults.length})
                  <ChevronDown className={`h-4 w-4 ml-auto transition-transform ${showFlagged ? "rotate-180" : ""}`} />
                </CardTitle>
              </CardHeader>
            </CollapsibleTrigger>
            <CollapsibleContent>
              <CardContent>
                <p className="text-xs text-muted-foreground mb-3">
                  These results were flagged by Hard Guard validation and may be unreliable due to data quality issues or suspicious patterns.
                </p>
                <div className="overflow-x-auto">
                  <table className="w-full text-xs" data-testid="table-flagged-results">
                    <thead>
                      <tr className="border-b">
                        <th className="text-left p-2">Rank</th>
                        <th className="text-right p-2">Score</th>
                        <th className="text-right p-2">Return%</th>
                        <th className="text-right p-2">MaxDD%</th>
                        <th className="text-right p-2">Trades</th>
                        <th className="text-left p-2">Flag Reason</th>
                      </tr>
                    </thead>
                    <tbody>
                      {flaggedResults.slice(0, 10).map((result) => (
                        <tr
                          key={result.rank}
                          className="border-b hover:bg-muted/50 cursor-pointer opacity-70"
                          onClick={() => openResultDetail(result)}
                          data-testid={`row-flagged-${result.rank}`}
                        >
                          <td className="p-2 font-mono">#{result.rank}</td>
                          <td className="p-2 text-right font-mono">
                            {result.metrics.score.toFixed(2)}
                          </td>
                          <td className={`p-2 text-right font-mono ${result.metrics.netReturnPct >= 0 ? "text-green-500" : "text-red-500"}`}>
                            {result.metrics.netReturnPct.toFixed(2)}%
                          </td>
                          <td className="p-2 text-right font-mono text-red-400">
                            {result.metrics.maxDDPct.toFixed(2)}%
                          </td>
                          <td className="p-2 text-right font-mono">
                            {result.metrics.trades}
                          </td>
                          <td className="p-2 text-left">
                            {result.hardGuard?.ruleViolations.slice(0, 2).map((rule, i) => (
                              <Badge key={i} variant="outline" className="text-xs mr-1 text-yellow-500 border-yellow-500/30">
                                {rule}
                              </Badge>
                            ))}
                            {(result.hardGuard?.ruleViolations.length || 0) > 2 && (
                              <span className="text-muted-foreground text-xs">
                                +{(result.hardGuard?.ruleViolations.length || 0) - 2} more
                              </span>
                            )}
                          </td>
                        </tr>
                      ))}
                    </tbody>
                  </table>
                </div>
              </CardContent>
            </CollapsibleContent>
          </Card>
        </Collapsible>
      )}

      {jobState?.dataQuality && (
        <Card className="mt-4">
          <CardHeader className="pb-2">
            <CardTitle className="text-sm flex items-center gap-2">
              <FileCheck className="h-4 w-4" />
              Diagnostics
            </CardTitle>
          </CardHeader>
          <CardContent>
            <div className="grid grid-cols-3 gap-4 text-sm">
              <div>
                <span className="text-muted-foreground">Data Source:</span>{" "}
                <span className="font-mono">{jobState.dataQuality.dataSource}</span>
              </div>
              <div>
                <span className="text-muted-foreground">Price Mode:</span>{" "}
                <span className="font-mono">{jobState.dataQuality.priceMode}</span>
              </div>
              <div>
                <span className="text-muted-foreground">Symbols:</span>{" "}
                <span className="font-mono">{jobState.dataQuality.symbolsCovered}</span>
              </div>
              <div>
                <span className="text-muted-foreground">Bars Processed:</span>{" "}
                <span className="font-mono">{jobState.dataQuality.barsProcessed}</span>
              </div>
              <div>
                <span className="text-muted-foreground">Missing Bars:</span>{" "}
                <span className="font-mono text-yellow-500">{jobState.dataQuality.missingBars}</span>
              </div>
              <div>
                <span className="text-muted-foreground">Funding:</span>{" "}
                <span className="font-mono">
                  {jobState.dataQuality.fundingRatesAvailable ? "Available" : "Approximate"}
                </span>
              </div>
            </div>
            {jobState.dataQuality.warnings.length > 0 && (
              <div className="mt-4 space-y-1">
                {jobState.dataQuality.warnings.slice(0, 5).map((warn, i) => (
                  <div key={i} className="text-xs text-yellow-500 flex items-center gap-1">
                    <AlertTriangle className="h-3 w-3" />
                    {warn}
                  </div>
                ))}
              </div>
            )}
          </CardContent>
        </Card>
      )}

      <Sheet open={drawerOpen} onOpenChange={setDrawerOpen}>
        <SheetContent className="w-full sm:max-w-lg overflow-y-auto">
          <SheetHeader>
            <SheetTitle>Strategy Details</SheetTitle>
            <SheetDescription>
              Rank #{selectedResult?.rank} - Score: {selectedResult?.metrics.score.toFixed(2)}
            </SheetDescription>
          </SheetHeader>

          {selectedResult && (
            <div className="mt-6 space-y-6">
              <div>
                <h4 className="font-semibold mb-2 flex items-center gap-2">
                  <TrendingUp className="h-4 w-4" />
                  Performance Metrics
                </h4>
                <div className="grid grid-cols-2 gap-2 text-sm">
                  <div className="bg-muted p-2 rounded">
                    <span className="text-muted-foreground">Gross Return:</span>{" "}
                    <span className="font-mono">{selectedResult.metrics.grossReturnPct.toFixed(2)}%</span>
                  </div>
                  <div className="bg-muted p-2 rounded">
                    <span className="text-muted-foreground">Net Return:</span>{" "}
                    <span className={`font-mono ${selectedResult.metrics.netReturnPct >= 0 ? "text-green-500" : "text-red-500"}`}>
                      {selectedResult.metrics.netReturnPct.toFixed(2)}%
                    </span>
                  </div>
                  <div className="bg-muted p-2 rounded">
                    <span className="text-muted-foreground">Sharpe:</span>{" "}
                    <span className="font-mono">{selectedResult.metrics.sharpeRatio.toFixed(2)}</span>
                  </div>
                  <div className="bg-muted p-2 rounded">
                    <span className="text-muted-foreground">Sortino:</span>{" "}
                    <span className="font-mono">{selectedResult.metrics.sortino.toFixed(2)}</span>
                  </div>
                  <div className="bg-muted p-2 rounded">
                    <span className="text-muted-foreground">Avg Bars Held:</span>{" "}
                    <span className="font-mono">{selectedResult.metrics.avgHoldingBars.toFixed(1)}</span>
                  </div>
                  <div className="bg-muted p-2 rounded">
                    <span className="text-muted-foreground">Max Consec Losses:</span>{" "}
                    <span className="font-mono">{selectedResult.metrics.maxConsecutiveLosses}</span>
                  </div>
                </div>
              </div>

              <div>
                <h4 className="font-semibold mb-2 flex items-center gap-2">
                  <DollarSign className="h-4 w-4" />
                  Cost Breakdown
                </h4>
                <div className="grid grid-cols-2 gap-2 text-sm">
                  <div className="bg-muted p-2 rounded">
                    <span className="text-muted-foreground">Total Fees:</span>{" "}
                    <span className="font-mono text-red-400">${selectedResult.costBreakdown.totalFeeCost.toFixed(2)}</span>
                  </div>
                  <div className="bg-muted p-2 rounded">
                    <span className="text-muted-foreground">Total Slippage:</span>{" "}
                    <span className="font-mono text-red-400">${selectedResult.costBreakdown.totalSlippageCost.toFixed(2)}</span>
                  </div>
                  <div className="bg-muted p-2 rounded">
                    <span className="text-muted-foreground">Total Funding:</span>{" "}
                    <span className="font-mono text-red-400">${selectedResult.costBreakdown.totalFundingCost.toFixed(2)}</span>
                  </div>
                  <div className="bg-muted p-2 rounded">
                    <span className="text-muted-foreground">Net Cost %:</span>{" "}
                    <span className="font-mono text-red-400">{selectedResult.costBreakdown.netCostPct.toFixed(2)}%</span>
                  </div>
                </div>
              </div>

              <div>
                <h4 className="font-semibold mb-2 flex items-center gap-2">
                  <Shield className="h-4 w-4" />
                  Validation Report
                </h4>
                <div className="space-y-2">
                  <ValidationRow
                    label="Min Trades"
                    check={selectedResult.validationReport.minTrades}
                  />
                  <ValidationRow
                    label="Max Drawdown"
                    check={selectedResult.validationReport.maxDrawdown}
                    suffix="%"
                  />
                  <ValidationRow
                    label="Min Win Rate"
                    check={selectedResult.validationReport.minWinRate}
                    suffix="%"
                  />
                  <ValidationRow
                    label="Min Score"
                    check={selectedResult.validationReport.minScore}
                  />
                  <ValidationRow
                    label="Max Fees Ratio"
                    check={selectedResult.validationReport.maxFeesRatio}
                  />
                </div>
                {selectedResult.validationReport.warnings.length > 0 && (
                  <div className="mt-4 space-y-1">
                    {selectedResult.validationReport.warnings.map((warn, i) => (
                      <div key={i} className="text-xs text-yellow-500 flex items-center gap-1">
                        <AlertTriangle className="h-3 w-3" />
                        {warn}
                      </div>
                    ))}
                  </div>
                )}
              </div>

              {/* Hard Guard Section */}
              {selectedResult.hardGuard && (
                <div>
                  <h4 className="font-semibold mb-2 flex items-center gap-2">
                    <ShieldAlert className="h-4 w-4" />
                    Hard Guard Status
                  </h4>
                  <div className="p-3 rounded border">
                    <div className="flex items-center gap-2 mb-2">
                      {selectedResult.hardGuard.ok ? (
                        <Badge variant="default" className="text-green-500">
                          <CheckCircle2 className="h-3 w-3 mr-1" />
                          PASSED
                        </Badge>
                      ) : (
                        <Badge variant="outline" className="text-yellow-500 border-yellow-500/30">
                          <AlertTriangle className="h-3 w-3 mr-1" />
                          FLAGGED
                        </Badge>
                      )}
                    </div>
                    {selectedResult.hardGuard.ruleViolations.length > 0 && (
                      <div className="space-y-1">
                        {selectedResult.hardGuard.ruleViolations.map((rule, i) => (
                          <div key={i} className="text-xs text-yellow-500 flex items-center gap-1">
                            <XCircle className="h-3 w-3" />
                            {rule}
                          </div>
                        ))}
                      </div>
                    )}
                    {selectedResult.hardGuard.reasons.length > 0 && (
                      <div className="mt-2 space-y-1">
                        {selectedResult.hardGuard.reasons.map((reason, i) => (
                          <div key={i} className="text-xs text-muted-foreground">
                            {reason}
                          </div>
                        ))}
                      </div>
                    )}
                  </div>
                </div>
              )}

              <div>
                <h4 className="font-semibold mb-2 flex items-center gap-2">
                  <Settings2 className="h-4 w-4" />
                  Parameters
                </h4>
                <pre className="bg-muted p-2 rounded text-xs font-mono overflow-x-auto">
                  {JSON.stringify(selectedResult.params, null, 2)}
                </pre>
              </div>
            </div>
          )}
        </SheetContent>
      </Sheet>
    </PageContainer>
  );
}

function ValidationRow({
  label,
  check,
  suffix = "",
}: {
  label: string;
  check: { required: number; actual: number; passed: boolean };
  suffix?: string;
}) {
  return (
    <div className="flex items-center justify-between text-sm bg-muted p-2 rounded">
      <span className="text-muted-foreground">{label}</span>
      <div className="flex items-center gap-2">
        <span className="font-mono">
          {check.actual.toFixed(check.actual % 1 === 0 ? 0 : 2)}{suffix} / {check.required}{suffix}
        </span>
        {check.passed ? (
          <CheckCircle2 className="h-4 w-4 text-green-500" />
        ) : (
          <XCircle className="h-4 w-4 text-red-500" />
        )}
      </div>
    </div>
  );
}
