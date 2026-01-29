import { useState } from "react";
import { useQuery } from "@tanstack/react-query";
import { Card, CardContent, CardHeader, CardTitle } from "@/components/ui/card";
import { Badge } from "@/components/ui/badge";
import { Skeleton } from "@/components/ui/skeleton";
import { ScrollArea } from "@/components/ui/scroll-area";
import { TrendingUp, TrendingDown, Activity, AlertCircle, Zap, Coins } from "lucide-react";
import type { TopMover, KlineData } from "@shared/schema";
import { ChartModal } from "@/components/chart-modal";

interface Commodity {
  symbol: string;
  name: string;
  price: number;
  change24h?: number;
  element: string;
}

function SignalBadge({ color, symbol }: { color: string; symbol?: string }) {
  const variants: Record<string, { bg: string; text: string; label: string }> = {
    GRAY: { bg: "bg-muted", text: "text-muted-foreground", label: "No Signal" },
    GREEN: { bg: "bg-emerald-500/20", text: "text-emerald-400", label: "Ready" },
    YELLOW: { bg: "bg-yellow-500/20", text: "text-yellow-400", label: "Confirm" },
    RED: { bg: "bg-red-500/20", text: "text-red-400", label: "Overheat" },
  };

  const v = variants[color] || variants.GRAY;

  return (
    <Badge className={`${v.bg} ${v.text} border-0 font-medium`} data-testid={`badge-signal-${symbol || color.toLowerCase()}`}>
      <span className={`w-2 h-2 rounded-full mr-1.5 ${color === "GRAY" ? "bg-muted-foreground" : color === "GREEN" ? "bg-emerald-400" : color === "YELLOW" ? "bg-yellow-400" : "bg-red-400"}`} />
      {v.label}
    </Badge>
  );
}

function RegimeBadge({ regime, symbol }: { regime?: string; symbol?: string }) {
  if (!regime) return null;
  
  const variants: Record<string, { bg: string; text: string; label: string }> = {
    PRE_PUMP: { bg: "bg-blue-500/20", text: "text-blue-400", label: "Pre-Pump" },
    CONTINUATION: { bg: "bg-purple-500/20", text: "text-purple-400", label: "Continuation" },
    PARABOLIC: { bg: "bg-orange-500/20", text: "text-orange-400", label: "Parabolic" },
  };

  const v = variants[regime] || { bg: "bg-muted", text: "text-muted-foreground", label: regime };

  return (
    <Badge className={`${v.bg} ${v.text} border-0 font-medium text-xs`} data-testid={`badge-regime-${symbol || regime.toLowerCase()}`}>
      {v.label}
    </Badge>
  );
}

function SignalCard({ mover, onClick }: { mover: TopMover; onClick: () => void }) {
  const changePercent = parseFloat(mover.priceChangePercent);
  const isPositive = changePercent >= 0;
  const color = mover.signal.color;

  const bgColors: Record<string, string> = {
    GREEN: "bg-emerald-500/10 border-emerald-500/30 hover:bg-emerald-500/20",
    YELLOW: "bg-yellow-500/10 border-yellow-500/30 hover:bg-yellow-500/20",
  };

  return (
    <Card 
      className={`${bgColors[color] || "bg-card"} cursor-pointer transition-colors`}
      onClick={onClick}
      data-testid={`card-signal-${mover.symbol}`}
    >
      <CardContent className="p-3">
        <div className="flex items-center justify-between mb-2">
          <div className="flex items-center gap-2">
            <div className="w-8 h-8 rounded-md bg-background/50 flex items-center justify-center">
              <span className="text-xs font-mono font-bold">
                {mover.symbol.replace("USDT", "").slice(0, 4)}
              </span>
            </div>
            <div>
              <div className="font-medium text-sm">{mover.symbol.replace("USDT", "")}</div>
              <div className="text-xs text-muted-foreground font-mono">
                ${parseFloat(mover.lastPrice).toLocaleString(undefined, { minimumFractionDigits: 2, maximumFractionDigits: 4 })}
              </div>
            </div>
          </div>
          <div className={`flex items-center gap-1 ${isPositive ? "text-emerald-400" : "text-red-400"}`}>
            {isPositive ? <TrendingUp className="w-3 h-3" /> : <TrendingDown className="w-3 h-3" />}
            <span className="font-mono text-xs font-medium">
              {isPositive ? "+" : ""}{changePercent.toFixed(1)}%
            </span>
          </div>
        </div>
        <div className="flex items-center gap-2 flex-wrap">
          <RegimeBadge regime={mover.regime?.regime} symbol={mover.symbol} />
          <SignalBadge color={color} symbol={mover.symbol} />
        </div>
        {mover.signal.reasons.length > 0 && (
          <div className="mt-2 text-xs text-muted-foreground line-clamp-2">
            {mover.signal.reasons[0]}
          </div>
        )}
      </CardContent>
    </Card>
  );
}

function MoverRow({ mover, onClick }: { mover: TopMover; onClick: () => void }) {
  const changePercent = parseFloat(mover.priceChangePercent);
  const isPositive = changePercent >= 0;

  return (
    <div
      className="flex items-center justify-between p-3 border-b border-border last:border-0 hover-elevate cursor-pointer transition-colors"
      onClick={onClick}
      data-testid={`row-mover-${mover.symbol}`}
    >
      <div className="flex items-center gap-3">
        <div className="w-10 h-10 rounded-md bg-muted flex items-center justify-center">
          <span className="text-xs font-mono font-bold text-foreground">
            {mover.symbol.replace("USDT", "").slice(0, 4)}
          </span>
        </div>
        <div>
          <div className="font-medium text-sm" data-testid={`text-symbol-${mover.symbol}`}>{mover.symbol}</div>
          <div className="text-xs text-muted-foreground font-mono" data-testid={`text-price-${mover.symbol}`}>
            ${parseFloat(mover.lastPrice).toLocaleString(undefined, { minimumFractionDigits: 2, maximumFractionDigits: 6 })}
          </div>
        </div>
      </div>

      <div className="flex items-center gap-2">
        <RegimeBadge regime={mover.regime?.regime} symbol={mover.symbol} />
        <SignalBadge color={mover.signal.color} symbol={mover.symbol} />
        
        <div className={`flex items-center gap-1 min-w-[80px] justify-end ${isPositive ? "text-emerald-400" : "text-red-400"}`} data-testid={`text-change-${mover.symbol}`}>
          {isPositive ? <TrendingUp className="w-4 h-4" /> : <TrendingDown className="w-4 h-4" />}
          <span className="font-mono text-sm font-medium">
            {isPositive ? "+" : ""}{changePercent.toFixed(2)}%
          </span>
        </div>
      </div>
    </div>
  );
}

function LoadingSkeleton() {
  return (
    <div className="space-y-1 p-2">
      {Array.from({ length: 10 }).map((_, i) => (
        <div key={i} className="flex items-center justify-between p-3">
          <div className="flex items-center gap-3">
            <Skeleton className="w-10 h-10 rounded-md" />
            <div className="space-y-2">
              <Skeleton className="h-4 w-24" />
              <Skeleton className="h-3 w-16" />
            </div>
          </div>
          <div className="flex items-center gap-4">
            <Skeleton className="h-6 w-20 rounded-full" />
            <Skeleton className="h-4 w-16" />
          </div>
        </div>
      ))}
    </div>
  );
}

export default function Watchlist() {
  const [selectedSymbol, setSelectedSymbol] = useState<string | null>(null);

  const { data: topMovers, isLoading, error, dataUpdatedAt } = useQuery<TopMover[]>({
    queryKey: ["/api/top-movers"],
    refetchInterval: 8000,
    staleTime: 5000,
  });

  const { data: commodities } = useQuery<Commodity[]>({
    queryKey: ["/api/commodities"],
    refetchInterval: 10000,
    staleTime: 8000,
  });

  const { data: klineData, isLoading: klineLoading } = useQuery<KlineData>({
    queryKey: ["/api/klines", selectedSymbol],
    queryFn: async () => {
      const res = await fetch(`/api/klines?symbol=${selectedSymbol}`);
      if (!res.ok) throw new Error("Failed to fetch klines");
      return res.json();
    },
    enabled: !!selectedSymbol,
    staleTime: 30000,
    retry: 2,
  });

  const signalCounts = topMovers?.reduce(
    (acc, m) => {
      acc[m.signal.color] = (acc[m.signal.color] || 0) + 1;
      return acc;
    },
    {} as Record<string, number>
  ) || {};

  const readySignals = topMovers?.filter(m => m.signal.color === "GREEN" || m.signal.color === "YELLOW") || [];

  return (
    <div className="min-h-screen bg-background p-4 md:p-6">
      <div className="max-w-4xl mx-auto space-y-6">
        <div className="space-y-2">
          <div className="flex items-center justify-between">
            <div>
              <h1 className="text-2xl font-bold tracking-tight">Binance Futures Signal Watcher</h1>
              <p className="text-sm text-muted-foreground">
                Real-time monitoring of USDT-M perpetual contracts with pre-rise signal detection
              </p>
            </div>
            <div className="flex items-center gap-2 text-xs text-muted-foreground">
              <Activity className="w-3 h-3" />
              <span>Last update: {dataUpdatedAt ? new Date(dataUpdatedAt).toLocaleTimeString() : "-"}</span>
            </div>
          </div>

          <Card className="bg-muted/30 border-border">
            <CardContent className="p-3">
              <div className="flex items-center gap-2 text-xs">
                <AlertCircle className="w-4 h-4 text-primary" />
                <span className="text-muted-foreground">
                  This is a <strong className="text-foreground">simulation tool</strong>. Data from Binance testnet API for display and strategy simulation.
                </span>
              </div>
            </CardContent>
          </Card>
        </div>

        <div className="grid grid-cols-4 gap-3">
          <Card className="bg-card">
            <CardContent className="p-3 text-center">
              <div className="text-2xl font-bold font-mono">{topMovers?.length || 0}</div>
              <div className="text-xs text-muted-foreground">Total Contracts</div>
            </CardContent>
          </Card>
          <Card className="bg-emerald-500/10 border-emerald-500/20">
            <CardContent className="p-3 text-center">
              <div className="text-2xl font-bold font-mono text-emerald-400">{signalCounts.GREEN || 0}</div>
              <div className="text-xs text-emerald-400/70">Ready</div>
            </CardContent>
          </Card>
          <Card className="bg-yellow-500/10 border-yellow-500/20">
            <CardContent className="p-3 text-center">
              <div className="text-2xl font-bold font-mono text-yellow-400">{signalCounts.YELLOW || 0}</div>
              <div className="text-xs text-yellow-400/70">Confirm</div>
            </CardContent>
          </Card>
          <Card className="bg-red-500/10 border-red-500/20">
            <CardContent className="p-3 text-center">
              <div className="text-2xl font-bold font-mono text-red-400">{signalCounts.RED || 0}</div>
              <div className="text-xs text-red-400/70">Overheat</div>
            </CardContent>
          </Card>
        </div>

        {commodities && commodities.length > 0 && (
          <Card className="bg-amber-500/5 border-amber-500/20">
            <CardHeader className="pb-2">
              <CardTitle className="text-sm flex items-center gap-2">
                <Coins className="w-4 h-4 text-amber-400" />
                Commodities
              </CardTitle>
            </CardHeader>
            <CardContent className="p-3 pt-0">
              <div className="flex flex-wrap gap-4">
                {commodities.map((commodity) => (
                  <div
                    key={commodity.symbol}
                    className="flex items-center gap-3 bg-background/50 rounded-md px-3 py-2 cursor-pointer hover:bg-background/80 transition-colors"
                    onClick={() => setSelectedSymbol(commodity.symbol)}
                    data-testid={`commodity-${commodity.symbol}`}
                  >
                    <div className={`w-8 h-8 rounded-full flex items-center justify-center ${commodity.element === "Ag" ? "bg-slate-400/20" : "bg-amber-500/20"}`}>
                      <span className={`text-sm font-bold ${commodity.element === "Ag" ? "text-slate-300" : "text-amber-400"}`}>{commodity.element}</span>
                    </div>
                    <div>
                      <div className="text-sm font-medium">{commodity.name}</div>
                      <div className="flex items-center gap-2">
                        <span className="text-sm font-mono">${commodity.price.toLocaleString(undefined, { minimumFractionDigits: 2, maximumFractionDigits: 2 })}</span>
                        {commodity.change24h !== undefined && (
                          <span className={`text-xs font-mono ${commodity.change24h >= 0 ? "text-emerald-400" : "text-red-400"}`}>
                            {commodity.change24h >= 0 ? "+" : ""}{commodity.change24h.toFixed(2)}%
                          </span>
                        )}
                      </div>
                    </div>
                  </div>
                ))}
              </div>
            </CardContent>
          </Card>
        )}

        {readySignals.length > 0 && (
          <Card className="border-primary/30">
            <CardHeader className="pb-3">
              <CardTitle className="text-lg flex items-center gap-2">
                <Zap className="w-5 h-5 text-yellow-400" />
                Active Signals
                <Badge variant="outline" className="ml-2">{readySignals.length}</Badge>
              </CardTitle>
            </CardHeader>
            <CardContent className="p-3 pt-0">
              <div className="grid grid-cols-1 sm:grid-cols-2 md:grid-cols-3 gap-3">
                {readySignals.map((mover) => (
                  <SignalCard
                    key={mover.symbol}
                    mover={mover}
                    onClick={() => setSelectedSymbol(mover.symbol)}
                  />
                ))}
              </div>
            </CardContent>
          </Card>
        )}

        <Card>
          <CardHeader className="pb-3">
            <CardTitle className="text-lg flex items-center gap-2">
              <TrendingUp className="w-5 h-5 text-primary" />
              Top Movers (24h)
            </CardTitle>
          </CardHeader>
          <CardContent className="p-0">
            <ScrollArea className="h-[calc(100vh-500px)] min-h-[300px]">
              {isLoading ? (
                <LoadingSkeleton />
              ) : error ? (
                <div className="flex flex-col items-center justify-center py-12 text-muted-foreground">
                  <AlertCircle className="w-8 h-8 mb-2" />
                  <p>Failed to load data</p>
                  <p className="text-xs">Please check your connection</p>
                </div>
              ) : topMovers && topMovers.length > 0 ? (
                <div>
                  {topMovers.map((mover) => (
                    <MoverRow
                      key={mover.symbol}
                      mover={mover}
                      onClick={() => setSelectedSymbol(mover.symbol)}
                    />
                  ))}
                </div>
              ) : (
                <div className="flex flex-col items-center justify-center py-12 text-muted-foreground">
                  <Activity className="w-8 h-8 mb-2" />
                  <p>No contracts found</p>
                </div>
              )}
            </ScrollArea>
          </CardContent>
        </Card>
      </div>

      <ChartModal
        symbol={selectedSymbol}
        data={klineData}
        isLoading={klineLoading}
        onClose={() => setSelectedSymbol(null)}
      />
    </div>
  );
}
