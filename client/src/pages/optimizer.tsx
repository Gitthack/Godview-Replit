import { useState, useEffect, useRef } from "react";
import { useQuery, useMutation, useQueryClient } from "@tanstack/react-query";
import { Card, CardContent, CardHeader, CardTitle } from "@/components/ui/card";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from "@/components/ui/select";
import { Progress } from "@/components/ui/progress";
import { ScrollArea } from "@/components/ui/scroll-area";
import { StatCard } from "@/components/ui/stat-card";
import { PageHeader } from "@/components/ui/page-header";
import { PageContainer } from "@/components/ui/page-container";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { useToast } from "@/hooks/use-toast";
import { 
  Settings2, Play, RefreshCw, TrendingUp, TrendingDown, 
  Activity, Target, BarChart3, CheckCircle2, XCircle, Loader2
} from "lucide-react";
import { apiRequest } from "@/lib/queryClient";
import type { OptimizerJobState, OptimizerResult, LongParams, ShortParams, PositionSizingMode } from "@shared/schema";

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
  const [days, setDays] = useState(60);
  const [topK, setTopK] = useState(30);
  const [numCandidates, setNumCandidates] = useState(80);
  const [trainDays, setTrainDays] = useState(30);
  const [testDays, setTestDays] = useState(7);
  const [stepDays, setStepDays] = useState(7);
  const [activeJobId, setActiveJobId] = useState<string | null>(null);
  const [logs, setLogs] = useState<string[]>([]);
  const eventSourceRef = useRef<EventSource | null>(null);

  const [initialEquity, setInitialEquity] = useState(1000);
  const [leverage, setLeverage] = useState(3);
  const [positionSizingMode, setPositionSizingMode] = useState<PositionSizingMode>("RISK_PCT");
  const [riskPerTrade, setRiskPerTrade] = useState(1.0);
  const [marginPerTrade, setMarginPerTrade] = useState(100);
  const [maxMarginPct, setMaxMarginPct] = useState(90);
  const [maxOpenPositions, setMaxOpenPositions] = useState(1);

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

      <div className="grid grid-cols-1 lg:grid-cols-3 gap-6">
        <Card className="lg:col-span-1">
          <CardHeader>
            <CardTitle className="text-lg flex items-center gap-2">
              <Target className="h-5 w-5 text-blue-400" />
              Configuration
            </CardTitle>
          </CardHeader>
          <CardContent className="space-y-4">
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
  const { metrics, rank, params } = result;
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
