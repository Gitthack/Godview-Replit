import { useQuery } from "@tanstack/react-query";
import { useState, useEffect } from "react";
import { Card, CardContent, CardHeader, CardTitle, CardDescription } from "@/components/ui/card";
import { Button } from "@/components/ui/button";
import { Badge } from "@/components/ui/badge";
import { Input } from "@/components/ui/input";
import { Switch } from "@/components/ui/switch";
import { Label } from "@/components/ui/label";
import { AlertTriangle, CheckCircle, XCircle, Search, RefreshCw, Pause, Play, Shield, Activity, Server } from "lucide-react";
import { PageContainer } from "@/components/ui/page-container";
import { PageHeader } from "@/components/ui/page-header";

interface PriceData {
  last: number;
  mark: number;
  index: number;
  bid: number;
  ask: number;
  fundingRate: number;
  nextFundingTime: number;
  ts: number;
}

interface InternalPriceData {
  last: number;
  mark: number;
  index: number;
  source: string;
  ts: number;
}

interface DiffBps {
  last: number;
  mark: number;
  index: number;
}

interface SanityCheck {
  ok: boolean;
  flags: string[];
}

interface AuditRow {
  symbol: string;
  internal: InternalPriceData;
  binance: PriceData;
  diffBps: DiffBps;
  sanity: SanityCheck;
}

interface AuditResponse {
  env: "live" | "testnet";
  baseUrl: string;
  liveBaseUrl: string;
  ts: number;
  rows: AuditRow[];
}

interface EnvInfo {
  env: "live" | "testnet";
  baseUrl: string;
  liveBaseUrl: string;
  isTestnet: boolean;
  priceGuardEnabled: boolean;
  guardHitCount: number;
}

function formatPrice(price: number): string {
  if (price === 0) return "N/A";
  if (price < 0.01) return price.toFixed(8);
  if (price < 1) return price.toFixed(6);
  if (price < 100) return price.toFixed(4);
  return price.toFixed(2);
}

function formatBps(bps: number): string {
  if (bps === 0) return "0";
  if (bps < 10) return bps.toFixed(2);
  return bps.toFixed(1);
}

function getBpsColor(bps: number): string {
  if (bps > 50) return "text-red-500";
  if (bps > 20) return "text-yellow-500";
  return "text-green-500";
}

function getFlagColor(flag: string): "destructive" | "secondary" {
  if (flag.includes("MISMATCH") || flag.includes("INVALID") || flag.includes("TESTNET")) {
    return "destructive";
  }
  return "secondary";
}

export default function AuditPage() {
  const [searchTerm, setSearchTerm] = useState("");
  const [showOnlyErrors, setShowOnlyErrors] = useState(false);
  const [isPaused, setIsPaused] = useState(false);
  const [lastRefresh, setLastRefresh] = useState<Date | null>(null);

  const { data: envInfo, refetch: refetchEnv } = useQuery<EnvInfo>({
    queryKey: ["/api/audit/env"],
    refetchInterval: isPaused ? false : 10000,
  });

  const { data: auditData, isLoading, refetch: refetchPrices } = useQuery<AuditResponse>({
    queryKey: ["/api/audit/prices"],
    refetchInterval: isPaused ? false : 5000,
  });

  const { data: guardStats } = useQuery<{ guardHitCount: number; priceGuardEnabled: boolean }>({
    queryKey: ["/api/audit/guard-stats"],
    refetchInterval: isPaused ? false : 10000,
  });

  useEffect(() => {
    if (auditData) {
      setLastRefresh(new Date(auditData.ts));
    }
  }, [auditData]);

  const handleRefresh = () => {
    refetchEnv();
    refetchPrices();
  };

  const filteredRows = (auditData?.rows || []).filter(row => {
    const matchesSearch = row.symbol.toLowerCase().includes(searchTerm.toLowerCase());
    const matchesErrorFilter = !showOnlyErrors || !row.sanity.ok;
    return matchesSearch && matchesErrorFilter;
  });

  const errorCount = (auditData?.rows || []).filter(r => !r.sanity.ok).length;
  const totalCount = (auditData?.rows || []).length;

  const isTestnet = envInfo?.isTestnet ?? false;

  return (
    <PageContainer>
      <PageHeader
        icon={Shield}
        title="Price Audit"
        subtitle="Compare internal prices vs Binance LIVE prices"
        badge={
          isTestnet 
            ? { text: "TESTNET", variant: "danger" as const }
            : { text: "LIVE", variant: "success" as const }
        }
      />

      {isTestnet && (
        <Card className="mb-6 border-red-500 bg-red-500/10">
          <CardContent className="pt-6">
            <div className="flex items-start gap-4">
              <AlertTriangle className="w-8 h-8 text-red-500 flex-shrink-0" />
              <div>
                <h3 className="font-bold text-red-500 text-lg">Warning: Using TESTNET Prices</h3>
                <p className="text-muted-foreground mt-1">
                  Your system is connected to Binance TESTNET which has different prices than the live market.
                  This will cause P&L calculations to be inaccurate.
                </p>
                <p className="text-sm mt-2">
                  <strong>Current URL:</strong> <code className="bg-muted px-2 py-1 rounded">{envInfo?.baseUrl}</code>
                </p>
                <p className="text-sm mt-1">
                  <strong>Fix:</strong> Set environment variable <code className="bg-muted px-2 py-1 rounded">BINANCE_ENV=live</code> or remove <code className="bg-muted px-2 py-1 rounded">BINANCE_BASE_URL</code>
                </p>
              </div>
            </div>
          </CardContent>
        </Card>
      )}

      <div className="grid grid-cols-1 md:grid-cols-4 gap-4 mb-6">
        <Card>
          <CardContent className="pt-6">
            <div className="flex items-center gap-2">
              <Server className="w-5 h-5 text-muted-foreground" />
              <div>
                <p className="text-sm text-muted-foreground">Environment</p>
                <p className="font-bold text-lg">{envInfo?.env?.toUpperCase() || "UNKNOWN"}</p>
              </div>
            </div>
          </CardContent>
        </Card>

        <Card>
          <CardContent className="pt-6">
            <div className="flex items-center gap-2">
              <Activity className="w-5 h-5 text-muted-foreground" />
              <div>
                <p className="text-sm text-muted-foreground">Symbols Monitored</p>
                <p className="font-bold text-lg">{totalCount}</p>
              </div>
            </div>
          </CardContent>
        </Card>

        <Card>
          <CardContent className="pt-6">
            <div className="flex items-center gap-2">
              {errorCount > 0 ? (
                <XCircle className="w-5 h-5 text-red-500" />
              ) : (
                <CheckCircle className="w-5 h-5 text-green-500" />
              )}
              <div>
                <p className="text-sm text-muted-foreground">Discrepancies</p>
                <p className={`font-bold text-lg ${errorCount > 0 ? "text-red-500" : "text-green-500"}`}>
                  {errorCount}
                </p>
              </div>
            </div>
          </CardContent>
        </Card>

        <Card>
          <CardContent className="pt-6">
            <div className="flex items-center gap-2">
              <Shield className="w-5 h-5 text-muted-foreground" />
              <div>
                <p className="text-sm text-muted-foreground">Guard Triggers</p>
                <p className="font-bold text-lg">{guardStats?.guardHitCount ?? 0}</p>
              </div>
            </div>
          </CardContent>
        </Card>
      </div>

      <Card className="mb-6">
        <CardHeader>
          <CardTitle className="flex items-center justify-between">
            <span>Price Comparison</span>
            <div className="flex items-center gap-4">
              <div className="flex items-center gap-2">
                <Search className="w-4 h-4 text-muted-foreground" />
                <Input
                  placeholder="Search symbol..."
                  value={searchTerm}
                  onChange={(e) => setSearchTerm(e.target.value)}
                  className="w-40"
                  data-testid="input-search-symbol"
                />
              </div>
              <div className="flex items-center gap-2">
                <Switch
                  id="show-errors"
                  checked={showOnlyErrors}
                  onCheckedChange={setShowOnlyErrors}
                  data-testid="switch-show-errors"
                />
                <Label htmlFor="show-errors" className="text-sm">Errors only</Label>
              </div>
              <Button
                variant="outline"
                size="sm"
                onClick={() => setIsPaused(!isPaused)}
                data-testid="button-pause-refresh"
              >
                {isPaused ? <Play className="w-4 h-4" /> : <Pause className="w-4 h-4" />}
              </Button>
              <Button
                variant="outline"
                size="sm"
                onClick={handleRefresh}
                data-testid="button-refresh"
              >
                <RefreshCw className="w-4 h-4" />
              </Button>
            </div>
          </CardTitle>
          <CardDescription>
            {lastRefresh && (
              <span>Last updated: {lastRefresh.toLocaleTimeString()} • </span>
            )}
            {isPaused ? "Paused" : "Refreshing every 5s"}
          </CardDescription>
        </CardHeader>
        <CardContent>
          {isLoading ? (
            <div className="text-center py-8 text-muted-foreground">Loading...</div>
          ) : (
            <div className="overflow-x-auto">
              <table className="w-full text-sm">
                <thead>
                  <tr className="border-b">
                    <th className="text-left p-2">Symbol</th>
                    <th className="text-right p-2">Internal Last</th>
                    <th className="text-right p-2">Binance Last</th>
                    <th className="text-right p-2">Diff (bps)</th>
                    <th className="text-right p-2">Internal Mark</th>
                    <th className="text-right p-2">Binance Mark</th>
                    <th className="text-right p-2">Diff (bps)</th>
                    <th className="text-right p-2">Bid</th>
                    <th className="text-right p-2">Ask</th>
                    <th className="text-left p-2">Status</th>
                  </tr>
                </thead>
                <tbody>
                  {filteredRows.map((row) => (
                    <tr
                      key={row.symbol}
                      className={`border-b hover-elevate ${!row.sanity.ok ? "bg-red-500/10" : ""}`}
                      data-testid={`row-${row.symbol}`}
                    >
                      <td className="p-2 font-mono font-bold">{row.symbol}</td>
                      <td className="p-2 text-right font-mono">{formatPrice(row.internal.last)}</td>
                      <td className="p-2 text-right font-mono">{formatPrice(row.binance.last)}</td>
                      <td className={`p-2 text-right font-mono ${getBpsColor(row.diffBps.last)}`}>
                        {formatBps(row.diffBps.last)}
                      </td>
                      <td className="p-2 text-right font-mono">{formatPrice(row.internal.mark)}</td>
                      <td className="p-2 text-right font-mono">{formatPrice(row.binance.mark)}</td>
                      <td className={`p-2 text-right font-mono ${getBpsColor(row.diffBps.mark)}`}>
                        {formatBps(row.diffBps.mark)}
                      </td>
                      <td className="p-2 text-right font-mono text-muted-foreground">
                        {formatPrice(row.binance.bid)}
                      </td>
                      <td className="p-2 text-right font-mono text-muted-foreground">
                        {formatPrice(row.binance.ask)}
                      </td>
                      <td className="p-2">
                        {row.sanity.ok ? (
                          <Badge className="bg-green-600 text-white">OK</Badge>
                        ) : (
                          <div className="flex flex-wrap gap-1">
                            {row.sanity.flags.map((flag, i) => (
                              <Badge key={i} variant={getFlagColor(flag)} className="text-xs">
                                {flag}
                              </Badge>
                            ))}
                          </div>
                        )}
                      </td>
                    </tr>
                  ))}
                </tbody>
              </table>
              {filteredRows.length === 0 && (
                <div className="text-center py-8 text-muted-foreground">
                  {showOnlyErrors ? "No discrepancies found" : "No data available"}
                </div>
              )}
            </div>
          )}
        </CardContent>
      </Card>

      <Card>
        <CardHeader>
          <CardTitle>Price Usage Documentation</CardTitle>
        </CardHeader>
        <CardContent className="space-y-4">
          <div>
            <h4 className="font-semibold">Paper P&L Calculation:</h4>
            <ul className="list-disc list-inside text-sm text-muted-foreground ml-2 mt-1">
              <li><strong>Unrealized P&L:</strong> Uses <code className="bg-muted px-1 rounded">markPrice</code> for position valuation</li>
              <li><strong>Entry Price:</strong> Uses <code className="bg-muted px-1 rounded">lastPrice</code> at signal trigger time</li>
              <li><strong>Exit Price:</strong> Uses <code className="bg-muted px-1 rounded">lastPrice</code> or kline close</li>
            </ul>
          </div>
          <div>
            <h4 className="font-semibold">Price Sources:</h4>
            <ul className="list-disc list-inside text-sm text-muted-foreground ml-2 mt-1">
              <li><code className="bg-muted px-1 rounded">/fapi/v1/ticker/24hr</code> - lastPrice, 24h change</li>
              <li><code className="bg-muted px-1 rounded">/fapi/v1/premiumIndex</code> - markPrice, indexPrice, funding</li>
              <li><code className="bg-muted px-1 rounded">/fapi/v1/klines</code> - OHLCV candles</li>
            </ul>
          </div>
          <div>
            <h4 className="font-semibold">Safety Guardrails:</h4>
            <ul className="list-disc list-inside text-sm text-muted-foreground ml-2 mt-1">
              <li>Price guard triggers if internal vs Binance diff exceeds 50 bps</li>
              <li>When triggered, uses Binance LIVE price instead of cached price</li>
              <li>All guard events logged to <code className="bg-muted px-1 rounded">data/audit_log.jsonl</code></li>
            </ul>
          </div>
        </CardContent>
      </Card>
    </PageContainer>
  );
}
