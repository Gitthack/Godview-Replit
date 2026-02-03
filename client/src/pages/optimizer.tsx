import { useState, useEffect, useRef } from "react";
import { useQuery, useMutation, useQueryClient } from "@tanstack/react-query";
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
import { 
  Settings2, Play, Activity, Target, BarChart3, CheckCircle2, XCircle, Loader2,
  AlertTriangle, Database, Server, Zap, Clock
} from "lucide-react";
import { apiRequest } from "@/lib/queryClient";
import type { OptimizerJobState, OptimizerResult, PositionSizingMode, OptimizerDiagnostics } from "@shared/schema";

interface OptimizerStats {
  cacheHits: number;
  diskHits: number;
  apiFetches: number;
  retries429: number;
  avgFetchTimeMs: number;
  totalFetchTimeMs: number;
  symbolsProcessed: number;
}

interface DataHealthInfo {
  baseUrl: string;
  useFallbackData: boolean;
  dataSource: "LIVE" | "FALLBACK";
  lastKnownPricesCount: number;
  timeDriftMs: number;
  status: string;
  priceChecks: Array<{
    symbol: string;
    lastPrice: number | null;
    markPrice: number | null;
    diffLastVsMark: number | null;
    status: "OK" | "WARN" | "ERROR";
  }>;
}

const STAGE_LABELS: Record<string, string> = {
  fetching_symbols: "Fetching Symbols",
  fetching_klines: "Fetching Klines",
  running_backtest: "Running Backtest",
  scoring: "Scoring Results",
  done: "Complete",
  error: "Error",
};

export default function Optimizer() {
  const queryClient = useQueryClient();
  const { toast } = useToast();
  const [side, setSide] = useState<"LONG" | "SHORT">("LONG");
  const [quickMode, setQuickMode] = useState(true);
  const [days, setDays] = useState(60);
  const [topK, setTopK] = useState(15);
  const [numCandidates, setNumCandidates] = useState(20);
  const [trainDays, setTrainDays] = useState(30);
  const [testDays, setTestDays] = useState(7);
  const [stepDays, setStepDays] = useState(7);
  const [activeJobId, setActiveJobId] = useState<string | null>(null);
  const [logs, setLogs] = useState<string[]>([]);
  const [runStats, setRunStats] = useState<OptimizerStats | null>(null);
  const [streamedResults, setStreamedResults] = useState<OptimizerResult[]>([]);
  const eventSourceRef = useRef<EventSource | null>(null);

  const [initialEquity, setInitialEquity] = useState(1000);
  const [leverage, setLeverage] = useState(3);
  const [positionSizingMode, setPositionSizingMode] = useState<PositionSizingMode>("RISK_PCT");
  const [riskPerTrade, setRiskPerTrade] = useState(1.0);
  const [marginPerTrade, setMarginPerTrade] = useState(100);
  const [maxMarginPct, setMaxMarginPct] = useState(90);
  const [maxOpenPositions, setMaxOpenPositions] = useState(1);

  const applyQuickMode = (quick: boolean) => {
    setQuickMode(quick);
    if (quick) {
      setDays(60);
      setTopK(15);
      setNumCandidates(20);
    } else {
      setDays(180);
      setTopK(30);
      setNumCandidates(80);
    }
  };

  const { data: jobState, refetch: refetchJob } = useQuery<OptimizerJobState | null>({
    queryKey: ["/api/optimizer/status", activeJobId],
    queryFn: async () => {
      if (!activeJobId) return null;
      const res = await fetch(`/api/optimizer/status/${activeJobId}`);
      if (!res.ok) return null;
      return res.json();
    },
    enabled: !!activeJobId,
    refetchInterval: activeJobId ? 2000 : false,
  });

  const { data: healthData } = useQuery<DataHealthInfo>({
    queryKey: ["/api/health/binance"],
    refetchInterval: 30000,
  });

  useEffect(() => {
    if (activeJobId) {
      if (eventSourceRef.current) {
        eventSourceRef.current.close();
      }
      
      const es = new EventSource(`/api/optimizer/stream/${activeJobId}`);
      eventSourceRef.current = es;

      es.onopen = () => {
        setLogs(prev => [...prev.slice(-49), "Connected to stream..."]);
      };

      es.onmessage = (event) => {
        try {
          const data = JSON.parse(event.data);
          if (data.log) {
            setLogs(prev => [...prev.slice(-49), data.log]);
          }
          if (data.type === "stats" && data.stats) {
            setRunStats(data.stats as OptimizerStats);
          }
          if (data.type === "result" && data.result) {
            setStreamedResults(prev => {
              const existing = prev.find(r => r.rank === data.result.rank);
              if (existing) return prev;
              return [...prev, data.result].sort((a, b) => a.rank - b.rank);
            });
          }
          refetchJob();
        } catch (e) {
          console.error("SSE parse error:", e);
        }
      };

      es.onerror = () => {
        es.close();
      };

      return () => {
        es.close();
      };
    }
  }, [activeJobId, refetchJob]);

  const startMutation = useMutation({
    mutationFn: async () => {
      const res = await apiRequest("POST", "/api/optimizer/start", {
        side,
        days,
        topK,
        interval: "30m",
        numCandidates,
        walkforward: {
          trainDays,
          testDays,
          stepDays,
        },
        includeFunding: false,
        accountConfig: {
          initialEquityUSDT: initialEquity,
          leverage,
          positionSizingMode,
          riskPerTrade,
          marginPerTradeUSDT: marginPerTrade,
          maxMarginUsePct: maxMarginPct / 100,
          maxOpenPositions,
        },
      });
      return res.json();
    },
    onSuccess: (data) => {
      setActiveJobId(data.jobId);
      setLogs([]);
      setRunStats(null);
      setStreamedResults([]);
      queryClient.invalidateQueries({ queryKey: ["/api/optimizer/jobs"] });
      toast({
        title: "Optimization Started",
        description: `Job ${data.jobId} is now running`,
      });
    },
    onError: (error: Error) => {
      toast({
        title: "Failed to Start",
        description: error.message || "Failed to start optimization job",
        variant: "destructive",
      });
    },
  });

  const isRunning = jobState?.status === "running" || jobState?.status === "pending";
  const isComplete = jobState?.status === "completed";
  const isFailed = jobState?.status === "failed";
  const progress = jobState?.progress || 0;
  const stage = jobState?.stage || "fetching_symbols";
  const results = jobState?.results || [];

  return (
    <PageContainer>
      <PageHeader
        icon={Settings2}
        title="Strategy Optimizer"
        subtitle="Walk-forward parameter optimization for LONG and SHORT strategies"
        badge={{ text: side, variant: side === "LONG" ? "default" : "danger" }}
      />

      {/* Data Health Panel */}
      <Card className="mb-6">
        <CardHeader className="py-3">
          <CardTitle className="text-sm flex items-center gap-2">
            <Server className="h-4 w-4 text-blue-400" />
            Data Health
            {healthData?.useFallbackData ? (
              <Badge variant="destructive" className="ml-2">FALLBACK MODE</Badge>
            ) : (
              <Badge variant="default" className="ml-2 bg-emerald-600">LIVE</Badge>
            )}
          </CardTitle>
        </CardHeader>
        <CardContent className="py-2">
          <div className="grid grid-cols-2 md:grid-cols-4 gap-4 text-sm">
            <div>
              <p className="text-muted-foreground text-xs">Source</p>
              <p className="font-mono">{healthData?.baseUrl?.replace("https://", "") || "..."}</p>
            </div>
            <div>
              <p className="text-muted-foreground text-xs">Time Drift</p>
              <p className="font-mono">{healthData?.timeDriftMs ? `${healthData.timeDriftMs}ms` : "N/A"}</p>
            </div>
            <div>
              <p className="text-muted-foreground text-xs">Cached Prices</p>
              <p className="font-mono">{healthData?.lastKnownPricesCount ?? 0}</p>
            </div>
            <div>
              <p className="text-muted-foreground text-xs">Status</p>
              <p className={`font-mono ${healthData?.useFallbackData ? "text-red-400" : "text-emerald-400"}`}>
                {healthData?.status || "Unknown"}
              </p>
            </div>
          </div>
          {healthData?.useFallbackData && (
            <div className="mt-3 p-2 rounded bg-destructive/10 text-destructive text-xs flex items-center gap-2">
              <AlertTriangle className="h-4 w-4" />
              <span>Binance API geo-blocked. Using fallback data - optimization results may be unreliable.</span>
            </div>
          )}
        </CardContent>
      </Card>

      <div className="grid grid-cols-1 lg:grid-cols-3 gap-6">
        <Card className="lg:col-span-1">
          <CardHeader>
            <CardTitle className="text-lg flex items-center gap-2">
              <Target className="h-5 w-5 text-blue-400" />
              Configuration
            </CardTitle>
          </CardHeader>
          <CardContent className="space-y-4">
            <div className="flex items-center justify-between p-3 rounded-md bg-muted/50 border">
              <div className="flex items-center gap-2">
                <Zap className={`h-4 w-4 ${quickMode ? "text-yellow-400" : "text-muted-foreground"}`} />
                <div>
                  <p className="text-sm font-medium">Quick Mode</p>
                  <p className="text-xs text-muted-foreground">
                    {quickMode ? "60d / 15 symbols / 20 candidates" : "Full: 180d / 30 symbols / 80 candidates"}
                  </p>
                </div>
              </div>
              <Switch
                checked={quickMode}
                onCheckedChange={applyQuickMode}
                data-testid="switch-quick-mode"
              />
            </div>

            <div className="space-y-2">
              <Label>Strategy Side</Label>
              <Select value={side} onValueChange={(v) => setSide(v as "LONG" | "SHORT")}>
                <SelectTrigger data-testid="select-side">
                  <SelectValue />
                </SelectTrigger>
                <SelectContent>
                  <SelectItem value="LONG">LONG</SelectItem>
                  <SelectItem value="SHORT">SHORT</SelectItem>
                </SelectContent>
              </Select>
            </div>

            <div className="grid grid-cols-2 gap-4">
              <div className="space-y-2">
                <Label>Data Days</Label>
                <Input 
                  type="number" 
                  value={days} 
                  onChange={(e) => setDays(Number(e.target.value))}
                  min={7}
                  max={180}
                  data-testid="input-days"
                />
              </div>
              <div className="space-y-2">
                <Label>Top K Symbols</Label>
                <Input 
                  type="number" 
                  value={topK} 
                  onChange={(e) => setTopK(Number(e.target.value))}
                  min={5}
                  max={50}
                  data-testid="input-topk"
                />
              </div>
            </div>

            <div className="space-y-2">
              <Label>Candidates</Label>
              <Input 
                type="number" 
                value={numCandidates} 
                onChange={(e) => setNumCandidates(Number(e.target.value))}
                min={10}
                max={200}
                data-testid="input-candidates"
              />
            </div>

            <div className="pt-2 border-t border-border">
              <p className="text-sm font-medium mb-3">Walk-Forward Settings</p>
              <div className="grid grid-cols-3 gap-2">
                <div className="space-y-1">
                  <Label className="text-xs">Train</Label>
                  <Input 
                    type="number" 
                    value={trainDays} 
                    onChange={(e) => setTrainDays(Number(e.target.value))}
                    min={7}
                    max={90}
                    data-testid="input-train-days"
                  />
                </div>
                <div className="space-y-1">
                  <Label className="text-xs">Test</Label>
                  <Input 
                    type="number" 
                    value={testDays} 
                    onChange={(e) => setTestDays(Number(e.target.value))}
                    min={3}
                    max={30}
                    data-testid="input-test-days"
                  />
                </div>
                <div className="space-y-1">
                  <Label className="text-xs">Step</Label>
                  <Input 
                    type="number" 
                    value={stepDays} 
                    onChange={(e) => setStepDays(Number(e.target.value))}
                    min={1}
                    max={14}
                    data-testid="input-step-days"
                  />
                </div>
              </div>
            </div>

            <div className="pt-2 border-t border-border">
              <p className="text-sm font-medium mb-3">Account & Position Sizing</p>
              <div className="grid grid-cols-2 gap-3">
                <div className="space-y-1">
                  <Label className="text-xs">Equity ($)</Label>
                  <Input 
                    type="number" 
                    value={initialEquity} 
                    onChange={(e) => setInitialEquity(Number(e.target.value))}
                    min={100}
                    max={100000}
                    data-testid="input-equity"
                  />
                </div>
                <div className="space-y-1">
                  <Label className="text-xs">Leverage</Label>
                  <Input 
                    type="number" 
                    value={leverage} 
                    onChange={(e) => setLeverage(Number(e.target.value))}
                    min={1}
                    max={20}
                    data-testid="input-leverage"
                  />
                </div>
              </div>
              
              <div className="mt-3 space-y-2">
                <Label className="text-xs">Position Sizing</Label>
                <Select 
                  value={positionSizingMode} 
                  onValueChange={(v) => setPositionSizingMode(v as PositionSizingMode)}
                >
                  <SelectTrigger data-testid="select-sizing-mode">
                    <SelectValue />
                  </SelectTrigger>
                  <SelectContent>
                    <SelectItem value="RISK_PCT">Risk % (default)</SelectItem>
                    <SelectItem value="FIXED_MARGIN">Fixed Margin</SelectItem>
                  </SelectContent>
                </Select>
              </div>

              {positionSizingMode === "RISK_PCT" ? (
                <div className="mt-3 space-y-1">
                  <Label className="text-xs">Risk per Trade (%)</Label>
                  <Input 
                    type="number" 
                    value={riskPerTrade} 
                    onChange={(e) => setRiskPerTrade(Number(e.target.value))}
                    min={0.5}
                    max={2.5}
                    step={0.1}
                    data-testid="input-risk-pct"
                  />
                </div>
              ) : (
                <div className="mt-3 space-y-1">
                  <Label className="text-xs">Margin per Trade ($)</Label>
                  <Input 
                    type="number" 
                    value={marginPerTrade} 
                    onChange={(e) => setMarginPerTrade(Number(e.target.value))}
                    min={50}
                    max={500}
                    data-testid="input-margin-per-trade"
                  />
                </div>
              )}

              <div className="mt-3 grid grid-cols-2 gap-3">
                <div className="space-y-1">
                  <Label className="text-xs">Max Margin (%)</Label>
                  <Input 
                    type="number" 
                    value={maxMarginPct} 
                    onChange={(e) => setMaxMarginPct(Number(e.target.value))}
                    min={50}
                    max={100}
                    data-testid="input-max-margin"
                  />
                </div>
                <div className="space-y-1">
                  <Label className="text-xs">Max Positions</Label>
                  <Input 
                    type="number" 
                    value={maxOpenPositions} 
                    onChange={(e) => setMaxOpenPositions(Number(e.target.value))}
                    min={1}
                    max={5}
                    data-testid="input-max-positions"
                  />
                </div>
              </div>
            </div>

            <Button 
              className="w-full" 
              onClick={() => {
                setLogs(["Starting optimization job..."]);
                toast({
                  title: "Starting...",
                  description: "Connecting to optimizer service",
                });
                startMutation.mutate();
              }}
              disabled={isRunning || startMutation.isPending}
              data-testid="button-start-optimizer"
            >
              {startMutation.isPending || isRunning ? (
                <>
                  <Loader2 className="h-4 w-4 mr-2 animate-spin" />
                  Running...
                </>
              ) : (
                <>
                  <Play className="h-4 w-4 mr-2" />
                  Start Optimization
                </>
              )}
            </Button>
          </CardContent>
        </Card>

        <Card className="lg:col-span-2">
          <CardHeader>
            <CardTitle className="text-lg flex items-center gap-2">
              <Activity className="h-5 w-5 text-emerald-400" />
              Progress
              {isComplete && <Badge variant="default" className="ml-2">Complete</Badge>}
              {isFailed && <Badge variant="destructive" className="ml-2">Failed</Badge>}
            </CardTitle>
          </CardHeader>
          <CardContent className="space-y-4">
            <div className="space-y-2">
              <div className="flex justify-between text-sm">
                <span className="text-muted-foreground">{STAGE_LABELS[stage] || stage}</span>
                <span className="font-mono">{progress}%</span>
              </div>
              <Progress value={progress} className="h-2" />
            </div>

            {runStats && (
              <div className="grid grid-cols-4 gap-2 p-2 rounded-md bg-muted/30 border text-xs">
                <div className="text-center">
                  <p className="text-muted-foreground">Cache Hit</p>
                  <p className="font-mono text-emerald-400">{runStats.cacheHits}</p>
                </div>
                <div className="text-center">
                  <p className="text-muted-foreground">Disk Hit</p>
                  <p className="font-mono text-blue-400">{runStats.diskHits}</p>
                </div>
                <div className="text-center">
                  <p className="text-muted-foreground">API Fetch</p>
                  <p className="font-mono text-yellow-400">{runStats.apiFetches}</p>
                </div>
                <div className="text-center">
                  <p className="text-muted-foreground">429 Retry</p>
                  <p className={`font-mono ${runStats.retries429 > 0 ? "text-red-400" : "text-muted-foreground"}`}>
                    {runStats.retries429}
                  </p>
                </div>
                <div className="text-center col-span-2">
                  <p className="text-muted-foreground">Avg Fetch Time</p>
                  <p className="font-mono">{runStats.avgFetchTimeMs}ms</p>
                </div>
                <div className="text-center col-span-2">
                  <p className="text-muted-foreground">Symbols Processed</p>
                  <p className="font-mono">{runStats.symbolsProcessed}</p>
                </div>
              </div>
            )}

            <ScrollArea className="h-48 rounded-md border bg-muted/30 p-3">
              <div className="space-y-1 font-mono text-xs">
                {logs.length === 0 && (
                  <p className="text-muted-foreground">No logs yet. Start an optimization job.</p>
                )}
                {logs.map((log, i) => (
                  <p key={i} className="text-muted-foreground">{log}</p>
                ))}
              </div>
            </ScrollArea>

            {jobState?.error && (
              <div className="flex items-center gap-2 p-3 rounded-md bg-destructive/10 text-destructive">
                <XCircle className="h-4 w-4" />
                <span className="text-sm">{jobState.error}</span>
              </div>
            )}
          </CardContent>
        </Card>
      </div>

      {/* Why 0 Trades Panel - shows when all results have 0 trades */}
      {isComplete && results.length > 0 && results.every(r => (r.metrics?.trades ?? 0) === 0) && (
        <Card className="mt-6 border-destructive/50">
          <CardHeader className="py-3">
            <CardTitle className="text-sm flex items-center gap-2 text-destructive">
              <AlertTriangle className="h-4 w-4" />
              Why 0 Trades?
            </CardTitle>
          </CardHeader>
          <CardContent className="py-2">
            <div className="text-sm space-y-2">
              {jobState?.diagnostics && (
                <>
                  <div className="grid grid-cols-2 md:grid-cols-4 gap-3">
                    <div>
                      <p className="text-muted-foreground text-xs">Data Source</p>
                      <p className={`font-mono ${jobState.diagnostics.dataSource === "FALLBACK" ? "text-red-400" : "text-emerald-400"}`}>
                        {jobState.diagnostics.dataSource}
                      </p>
                    </div>
                    <div>
                      <p className="text-muted-foreground text-xs">Symbols Loaded</p>
                      <p className="font-mono">{jobState.diagnostics.symbolsWithBars}/{jobState.diagnostics.totalSymbols}</p>
                    </div>
                    <div>
                      <p className="text-muted-foreground text-xs">Total Bars</p>
                      <p className="font-mono">{jobState.diagnostics.totalBars.toLocaleString()}</p>
                    </div>
                    <div>
                      <p className="text-muted-foreground text-xs">Signals Found</p>
                      <p className={`font-mono ${jobState.diagnostics.totalSignals === 0 ? "text-red-400" : "text-yellow-400"}`}>
                        {jobState.diagnostics.totalSignals}
                      </p>
                    </div>
                  </div>
                  {Object.keys(jobState.diagnostics.reasonSummary).length > 0 && (
                    <div className="mt-3">
                      <p className="text-xs text-muted-foreground mb-1">Skip Reasons:</p>
                      <div className="flex flex-wrap gap-2">
                        {Object.entries(jobState.diagnostics.reasonSummary).map(([reason, count]) => (
                          <Badge key={reason} variant="secondary" className="text-xs">
                            {reason}: {count as number}
                          </Badge>
                        ))}
                      </div>
                    </div>
                  )}
                  <div className="mt-3 p-2 rounded bg-muted text-xs text-muted-foreground">
                    <strong>Diagnosis:</strong>{" "}
                    {jobState.diagnostics.dataSource === "FALLBACK" 
                      ? "Using fallback data due to geo-restriction. Mock data doesn't generate realistic trading signals. Try from a different network or VPN."
                      : jobState.diagnostics.totalSignals === 0
                      ? "No GREEN/YELLOW signals found in data. Market conditions may be unfavorable or data period too short."
                      : "Signals exist but entry filters are too strict. Consider loosening RSI/distance thresholds or increasing data days."
                    }
                  </div>
                </>
              )}
              {!jobState?.diagnostics && (
                <p className="text-muted-foreground">No diagnostic data available. This may indicate a data fetching issue.</p>
              )}
            </div>
          </CardContent>
        </Card>
      )}

      {results.length > 0 && (
        <Card className="mt-6">
          <CardHeader>
            <CardTitle className="text-lg flex items-center gap-2">
              <BarChart3 className="h-5 w-5 text-yellow-400" />
              Top Results
            </CardTitle>
          </CardHeader>
          <CardContent>
            <div className="overflow-x-auto">
              <table className="w-full text-sm">
                <thead>
                  <tr className="border-b border-border">
                    <th className="text-left py-2 px-3 font-medium">Rank</th>
                    <th className="text-right py-2 px-3 font-medium">Return %</th>
                    <th className="text-right py-2 px-3 font-medium">Max DD %</th>
                    <th className="text-right py-2 px-3 font-medium">Trades</th>
                    <th className="text-right py-2 px-3 font-medium">Win Rate</th>
                    <th className="text-right py-2 px-3 font-medium">PF</th>
                    <th className="text-right py-2 px-3 font-medium">Score</th>
                    <th className="text-left py-2 px-3 font-medium">Diagnostics</th>
                    <th className="text-center py-2 px-3 font-medium">Actions</th>
                  </tr>
                </thead>
                <tbody>
                  {results.slice(0, 10).map((result) => (
                    <ResultRow key={result.rank} result={result} side={side} />
                  ))}
                </tbody>
              </table>
            </div>
          </CardContent>
        </Card>
      )}
    </PageContainer>
  );
}

function ResultRow({ result, side }: { result: OptimizerResult; side: "LONG" | "SHORT" }) {
  const { toast } = useToast();
  const [adopted, setAdopted] = useState(false);
  const [adopting, setAdopting] = useState(false);
  const { metrics, rank, params, diagnostics } = result;
  const returnPct = metrics?.returnPct ?? 0;
  const maxDD = metrics?.maxDDPct ?? 0;
  const trades = metrics?.trades ?? 0;
  const winRate = metrics?.winRate ?? 0;
  const pf = metrics?.profitFactor ?? 0;
  const score = metrics?.score ?? 0;

  const handleAdopt = async () => {
    setAdopting(true);
    try {
      const res = await apiRequest("POST", "/api/optimizer/adopt", {
        side,
        params,
        metrics,
      });
      if (res.ok) {
        setAdopted(true);
        toast({
          title: "Parameters Adopted!",
          description: `${side} strategy params saved. Return: ${returnPct.toFixed(1)}%, Score: ${score.toFixed(1)}`,
        });
      } else {
        throw new Error("Failed to adopt");
      }
    } catch (err) {
      toast({
        title: "Adoption Failed",
        description: "Could not save parameters",
        variant: "destructive",
      });
    } finally {
      setAdopting(false);
    }
  };

  return (
    <tr className="border-b border-border/50 hover-elevate">
      <td className="py-2 px-3">
        <Badge variant={rank === 1 ? "default" : "secondary"}>#{rank}</Badge>
      </td>
      <td className={`py-2 px-3 text-right font-mono ${returnPct >= 0 ? "text-emerald-400" : "text-red-400"}`}>
        {returnPct.toFixed(2)}%
      </td>
      <td className="py-2 px-3 text-right font-mono text-red-400">
        {maxDD.toFixed(2)}%
      </td>
      <td className="py-2 px-3 text-right font-mono">
        {trades}
      </td>
      <td className="py-2 px-3 text-right font-mono">
        {(winRate * 100).toFixed(1)}%
      </td>
      <td className="py-2 px-3 text-right font-mono">
        {pf.toFixed(2)}
      </td>
      <td className="py-2 px-3 text-right font-mono text-yellow-400">
        {score.toFixed(2)}
      </td>
      <td className="py-2 px-3 text-left">
        <span className="text-xs text-muted-foreground font-mono">
          {diagnostics || "-"}
        </span>
      </td>
      <td className="py-2 px-3 text-center">
        <Button 
          size="sm" 
          variant={adopted ? "default" : "outline"}
          onClick={handleAdopt}
          disabled={adopting || adopted}
          data-testid={`button-adopt-${rank}`}
        >
          {adopting ? (
            <Loader2 className="h-3 w-3 mr-1 animate-spin" />
          ) : (
            <CheckCircle2 className="h-3 w-3 mr-1" />
          )}
          {adopted ? "Adopted" : "Adopt"}
        </Button>
      </td>
    </tr>
  );
}
