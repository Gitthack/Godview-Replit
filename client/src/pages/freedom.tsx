import { useState } from "react";
import { useQuery, useMutation } from "@tanstack/react-query";
import { Card, CardContent, CardHeader, CardTitle } from "@/components/ui/card";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { Badge } from "@/components/ui/badge";
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from "@/components/ui/select";
import { ScrollArea } from "@/components/ui/scroll-area";
import { Skeleton } from "@/components/ui/skeleton";
import { useToast } from "@/hooks/use-toast";
import { queryClient, apiRequest } from "@/lib/queryClient";
import { TrendingUp, TrendingDown, DollarSign, Percent, Zap, X, Plus, Minus } from "lucide-react";
import type { TopMover, PaperAccountState, Position } from "@shared/schema";

export default function Freedom() {
  const { toast } = useToast();
  const [selectedSymbol, setSelectedSymbol] = useState("");
  const [inputType, setInputType] = useState<"NOTIONAL" | "MARGIN">("MARGIN");
  const [amountUSDT, setAmountUSDT] = useState("500");
  const [slPct, setSlPct] = useState("");
  const [tpPct, setTpPct] = useState("");

  const { data: topMovers, isLoading: loadingMovers } = useQuery<TopMover[]>({
    queryKey: ["/api/top-movers", { limit: 50 }],
    refetchInterval: 10000,
  });

  const { data: account, isLoading: loadingAccount } = useQuery<PaperAccountState>({
    queryKey: ["/api/paper/state"],
    refetchInterval: 3000,
  });

  const FIXED_LEVERAGE = 20;

  const openMutation = useMutation({
    mutationFn: async () => {
      return apiRequest("POST", "/api/paper/manual/open", {
        symbol: selectedSymbol,
        leverage: FIXED_LEVERAGE,
        inputType,
        amountUSDT: parseFloat(amountUSDT),
        slPct: slPct ? parseFloat(slPct) : undefined,
        tpPct: tpPct ? parseFloat(tpPct) : undefined,
      });
    },
    onSuccess: () => {
      toast({ title: "Position opened", description: `${selectedSymbol} position created` });
      queryClient.invalidateQueries({ queryKey: ["/api/paper/state"] });
      setSelectedSymbol("");
    },
    onError: (err: Error) => {
      toast({ title: "Failed to open position", description: err.message, variant: "destructive" });
    },
  });

  const closeMutation = useMutation({
    mutationFn: async ({ symbol, closePct }: { symbol: string; closePct: number }) => {
      return apiRequest("POST", "/api/paper/manual/close", { symbol, closePct });
    },
    onSuccess: (_, variables) => {
      toast({ title: "Position closed", description: `${variables.symbol} closed ${(variables.closePct * 100).toFixed(0)}%` });
      queryClient.invalidateQueries({ queryKey: ["/api/paper/state"] });
    },
    onError: (err: Error) => {
      toast({ title: "Failed to close position", description: err.message, variant: "destructive" });
    },
  });

  const closeAllMutation = useMutation({
    mutationFn: async () => {
      return apiRequest("POST", "/api/paper/manual/close-all");
    },
    onSuccess: () => {
      toast({ title: "All positions closed" });
      queryClient.invalidateQueries({ queryKey: ["/api/paper/state"] });
    },
    onError: (err: Error) => {
      toast({ title: "Failed to close all", description: err.message, variant: "destructive" });
    },
  });

  const symbols = topMovers?.map(m => m.symbol) || [];
  const positions = account?.positions || [];
  const manualPositions = positions.filter(p => p.source === "MANUAL");
  const autoPositions = positions.filter(p => p.source !== "MANUAL");

  const getSelectedMoverPrice = () => {
    const mover = topMovers?.find(m => m.symbol === selectedSymbol);
    return mover ? parseFloat(mover.lastPrice) : 0;
  };

  const calcNotional = () => {
    const amount = parseFloat(amountUSDT) || 0;
    return inputType === "NOTIONAL" ? amount : amount * FIXED_LEVERAGE;
  };

  const calcMargin = () => {
    const amount = parseFloat(amountUSDT) || 0;
    return inputType === "MARGIN" ? amount : amount / FIXED_LEVERAGE;
  };

  return (
    <div className="p-4 max-w-7xl mx-auto">
      <div className="grid grid-cols-1 lg:grid-cols-3 gap-4">
        <Card className="lg:col-span-2">
          <CardHeader>
            <CardTitle className="flex items-center gap-2">
              <Zap className="w-5 h-5 text-yellow-400" />
              Manual Trading
            </CardTitle>
          </CardHeader>
          <CardContent>
            <div className="grid grid-cols-1 md:grid-cols-2 gap-4">
              <div className="space-y-4">
                <div>
                  <Label htmlFor="symbol">Symbol</Label>
                  <Select value={selectedSymbol} onValueChange={setSelectedSymbol}>
                    <SelectTrigger id="symbol" data-testid="select-symbol">
                      <SelectValue placeholder="Select symbol" />
                    </SelectTrigger>
                    <SelectContent>
                      {symbols.map(s => (
                        <SelectItem key={s} value={s}>{s.replace("USDT", "")}</SelectItem>
                      ))}
                    </SelectContent>
                  </Select>
                </div>

                <div>
                  <Label>Leverage (Fixed)</Label>
                  <div className="h-9 px-3 flex items-center rounded-md border border-border bg-muted text-muted-foreground font-mono">
                    {FIXED_LEVERAGE}x
                  </div>
                </div>

                <div>
                  <Label htmlFor="inputType">Input Type</Label>
                  <Select value={inputType} onValueChange={(v) => setInputType(v as "NOTIONAL" | "MARGIN")}>
                    <SelectTrigger id="inputType" data-testid="select-input-type">
                      <SelectValue />
                    </SelectTrigger>
                    <SelectContent>
                      <SelectItem value="NOTIONAL">Notional (Position Size)</SelectItem>
                      <SelectItem value="MARGIN">Margin (Collateral)</SelectItem>
                    </SelectContent>
                  </Select>
                </div>

                <div>
                  <Label htmlFor="amount">Amount (USDT)</Label>
                  <Input
                    id="amount"
                    type="number"
                    value={amountUSDT}
                    onChange={(e) => setAmountUSDT(e.target.value)}
                    placeholder="100"
                    data-testid="input-amount"
                  />
                </div>
              </div>

              <div className="space-y-4">
                <div>
                  <Label htmlFor="slPct">Stop Loss % (optional)</Label>
                  <Input
                    id="slPct"
                    type="number"
                    value={slPct}
                    onChange={(e) => setSlPct(e.target.value)}
                    placeholder="2"
                    data-testid="input-sl"
                  />
                </div>

                <div>
                  <Label htmlFor="tpPct">Take Profit % (optional)</Label>
                  <Input
                    id="tpPct"
                    type="number"
                    value={tpPct}
                    onChange={(e) => setTpPct(e.target.value)}
                    placeholder="5"
                    data-testid="input-tp"
                  />
                </div>

                <div className="p-3 bg-muted rounded-md space-y-1 text-sm">
                  <div className="flex justify-between">
                    <span className="text-muted-foreground">Price:</span>
                    <span className="font-mono">${getSelectedMoverPrice().toFixed(4)}</span>
                  </div>
                  <div className="flex justify-between">
                    <span className="text-muted-foreground">Notional:</span>
                    <span className="font-mono">${calcNotional().toFixed(2)}</span>
                  </div>
                  <div className="flex justify-between">
                    <span className="text-muted-foreground">Margin:</span>
                    <span className="font-mono">${calcMargin().toFixed(2)}</span>
                  </div>
                  <div className="flex justify-between">
                    <span className="text-muted-foreground">Max per position:</span>
                    <span className="font-mono">${account?.manualCapital?.maxPerPosition || 500}</span>
                  </div>
                  <div className="flex justify-between">
                    <span className="text-muted-foreground">Cash Available:</span>
                    <span className="font-mono">${(account?.manualCapital?.cash || 0).toFixed(2)}</span>
                  </div>
                </div>

                <Button
                  className="w-full"
                  size="lg"
                  onClick={() => openMutation.mutate()}
                  disabled={!selectedSymbol || openMutation.isPending}
                  data-testid="button-open-position"
                >
                  <Plus className="w-4 h-4 mr-2" />
                  Open Long Position
                </Button>
              </div>
            </div>
          </CardContent>
        </Card>

        <Card>
          <CardHeader>
            <CardTitle className="flex items-center justify-between">
              <span>Manual Capital</span>
              <Badge variant="outline" className="font-mono">
                ${(account?.manualCapital?.equity || 0).toFixed(2)}
              </Badge>
            </CardTitle>
          </CardHeader>
          <CardContent className="space-y-3">
            <div className="flex justify-between text-sm">
              <span className="text-muted-foreground">Initial Capital</span>
              <span className="font-mono">${account?.manualCapital?.initialCapital || 1000}</span>
            </div>
            <div className="flex justify-between text-sm">
              <span className="text-muted-foreground">Cash Available</span>
              <span className="font-mono">${(account?.manualCapital?.cash || 0).toFixed(2)}</span>
            </div>
            <div className="flex justify-between text-sm">
              <span className="text-muted-foreground">Unrealized P&L</span>
              <span className={`font-mono ${(account?.manualCapital?.unrealizedPnl || 0) >= 0 ? "text-emerald-400" : "text-red-400"}`}>
                ${(account?.manualCapital?.unrealizedPnl || 0).toFixed(2)}
              </span>
            </div>
            <div className="flex justify-between text-sm">
              <span className="text-muted-foreground">Realized P&L</span>
              <span className={`font-mono ${(account?.manualCapital?.realizedPnl || 0) >= 0 ? "text-emerald-400" : "text-red-400"}`}>
                ${(account?.manualCapital?.realizedPnl || 0).toFixed(2)}
              </span>
            </div>
            <div className="flex justify-between text-sm">
              <span className="text-muted-foreground">Manual Positions</span>
              <span className="font-mono">{account?.manualCapital?.positionsCount || 0}</span>
            </div>
            <div className="flex justify-between text-sm">
              <span className="text-muted-foreground">Leverage</span>
              <span className="font-mono">{account?.manualCapital?.leverage || 20}x</span>
            </div>
            <div className="flex justify-between text-sm">
              <span className="text-muted-foreground">Max per Position</span>
              <span className="font-mono">${account?.manualCapital?.maxPerPosition || 500}</span>
            </div>
            {manualPositions.length > 0 && (
              <Button
                variant="destructive"
                size="sm"
                className="w-full mt-2"
                onClick={() => closeAllMutation.mutate()}
                disabled={closeAllMutation.isPending}
                data-testid="button-close-all"
              >
                <X className="w-4 h-4 mr-2" />
                Close All Manual Positions
              </Button>
            )}
          </CardContent>
        </Card>
      </div>

      <div className="mt-4 grid grid-cols-1 lg:grid-cols-2 gap-4">
        <Card>
          <CardHeader>
            <CardTitle className="text-sm flex items-center gap-2">
              <Badge className="bg-yellow-500/20 text-yellow-400 border-0">MANUAL</Badge>
              Manual Positions ({manualPositions.length})
            </CardTitle>
          </CardHeader>
          <CardContent>
            {loadingAccount ? (
              <div className="space-y-2">
                <Skeleton className="h-16 w-full" />
                <Skeleton className="h-16 w-full" />
              </div>
            ) : manualPositions.length === 0 ? (
              <div className="text-center py-8 text-muted-foreground">
                No manual positions open
              </div>
            ) : (
              <ScrollArea className="h-[300px]">
                <div className="space-y-2">
                  {manualPositions.map((pos) => (
                    <PositionCard
                      key={pos.id}
                      position={pos}
                      onClose={(pct) => closeMutation.mutate({ symbol: pos.symbol, closePct: pct })}
                      isPending={closeMutation.isPending}
                    />
                  ))}
                </div>
              </ScrollArea>
            )}
          </CardContent>
        </Card>

        <Card>
          <CardHeader>
            <CardTitle className="text-sm flex items-center gap-2">
              <Badge className="bg-blue-500/20 text-blue-400 border-0">AUTO</Badge>
              Signal-Based Positions ({autoPositions.length})
            </CardTitle>
          </CardHeader>
          <CardContent>
            {loadingAccount ? (
              <div className="space-y-2">
                <Skeleton className="h-16 w-full" />
                <Skeleton className="h-16 w-full" />
              </div>
            ) : autoPositions.length === 0 ? (
              <div className="text-center py-8 text-muted-foreground">
                No automated positions open
              </div>
            ) : (
              <ScrollArea className="h-[300px]">
                <div className="space-y-2">
                  {autoPositions.map((pos) => (
                    <PositionCard
                      key={pos.id}
                      position={pos}
                      onClose={(pct) => closeMutation.mutate({ symbol: pos.symbol, closePct: pct })}
                      isPending={closeMutation.isPending}
                    />
                  ))}
                </div>
              </ScrollArea>
            )}
          </CardContent>
        </Card>
      </div>
    </div>
  );
}

function PositionCard({ 
  position, 
  onClose, 
  isPending 
}: { 
  position: Position; 
  onClose: (pct: number) => void;
  isPending: boolean;
}) {
  const pnlColor = position.unrealizedPnl >= 0 ? "text-emerald-400" : "text-red-400";

  return (
    <div className="p-3 rounded-md bg-muted/50 border border-border" data-testid={`position-card-${position.symbol}`}>
      <div className="flex items-center justify-between mb-2">
        <div className="flex items-center gap-2">
          <span className="font-medium">{position.symbol.replace("USDT", "")}</span>
          <Badge variant="outline" className="text-xs">{position.leverage}x</Badge>
        </div>
        <div className={`flex items-center gap-1 ${pnlColor}`}>
          {position.unrealizedPnl >= 0 ? <TrendingUp className="w-3 h-3" /> : <TrendingDown className="w-3 h-3" />}
          <span className="font-mono text-sm">${position.unrealizedPnl.toFixed(2)}</span>
          <span className="text-xs">({position.unrealizedPnlPercent.toFixed(2)}%)</span>
        </div>
      </div>
      <div className="grid grid-cols-3 gap-2 text-xs text-muted-foreground mb-2">
        <div>
          <span>Entry: </span>
          <span className="font-mono text-foreground">${position.entryPrice.toFixed(4)}</span>
        </div>
        <div>
          <span>Mark: </span>
          <span className="font-mono text-foreground">${position.markPrice.toFixed(4)}</span>
        </div>
        <div>
          <span>Qty: </span>
          <span className="font-mono text-foreground">{position.qtyRemaining.toFixed(4)}</span>
        </div>
      </div>
      <div className="flex gap-1">
        <Button 
          size="sm" 
          variant="outline"
          onClick={() => onClose(0.25)}
          disabled={isPending}
          data-testid={`button-close-25-${position.symbol}`}
        >
          25%
        </Button>
        <Button 
          size="sm" 
          variant="outline"
          onClick={() => onClose(0.5)}
          disabled={isPending}
          data-testid={`button-close-50-${position.symbol}`}
        >
          50%
        </Button>
        <Button 
          size="sm" 
          variant="outline"
          onClick={() => onClose(0.75)}
          disabled={isPending}
          data-testid={`button-close-75-${position.symbol}`}
        >
          75%
        </Button>
        <Button 
          size="sm" 
          variant="destructive"
          onClick={() => onClose(1)}
          disabled={isPending}
          data-testid={`button-close-100-${position.symbol}`}
        >
          Close
        </Button>
      </div>
    </div>
  );
}
