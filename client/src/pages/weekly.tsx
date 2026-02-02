import { useQuery } from "@tanstack/react-query";
import { Card, CardContent, CardHeader, CardTitle } from "@/components/ui/card";
import { Activity } from "lucide-react";

interface SystemState {
  equity: number;
  cash: number;
  unrealizedPnl: number;
  realizedPnl: number;
  params?: { initialCapital?: number };
  settings?: { initialEquityUSDT?: number };
}

export default function Weekly() {
  // Fetch live state from all 4 systems
  const { data: intelState } = useQuery<SystemState>({
    queryKey: ["/api/paper/state"],
    refetchInterval: 5000,
  });

  const { data: readyState } = useQuery<SystemState>({
    queryKey: ["/api/paper-ready/state"],
    refetchInterval: 5000,
  });

  const { data: biState } = useQuery<SystemState>({
    queryKey: ["/api/paper-bi/state"],
    refetchInterval: 5000,
  });

  const { data: shortLabState } = useQuery<SystemState>({
    queryKey: ["/api/shortlab/state"],
    refetchInterval: 5000,
  });

  // Calculate combined P&L
  const intelPnl = (intelState?.realizedPnl ?? 0) + (intelState?.unrealizedPnl ?? 0);
  const readyPnl = (readyState?.realizedPnl ?? 0) + (readyState?.unrealizedPnl ?? 0);
  const biPnl = (biState?.realizedPnl ?? 0) + (biState?.unrealizedPnl ?? 0);
  const shortPnl = (shortLabState?.realizedPnl ?? 0) + (shortLabState?.unrealizedPnl ?? 0);
  const totalPnl = intelPnl + readyPnl + biPnl + shortPnl;

  return (
    <div className="p-4 max-w-7xl mx-auto">
      <div className="flex items-center gap-3 mb-4">
        <Activity className="w-6 h-6 text-primary" />
        <h1 className="text-2xl font-bold">Live P&L Dashboard</h1>
      </div>

      {/* Live P&L Dashboard - All Systems Horizontal */}
      <Card>
        <CardHeader className="py-2 px-3">
          <CardTitle className="text-sm flex items-center gap-2">
            <Activity className="w-4 h-4" />
            Real-time P&L (5s refresh)
          </CardTitle>
        </CardHeader>
        <CardContent className="px-3 pb-3">
          <div className="flex flex-wrap items-center gap-4 sm:gap-6">
            <PnlItem 
              name="InTeL" 
              pnl={intelPnl}
              equity={intelState?.equity ?? 0}
              hasUnrealized={(intelState?.unrealizedPnl ?? 0) !== 0}
            />
            <div className="h-6 w-px bg-border hidden sm:block" />
            <PnlItem 
              name="Paper Ready" 
              pnl={readyPnl}
              equity={readyState?.equity ?? 0}
              hasUnrealized={(readyState?.unrealizedPnl ?? 0) !== 0}
            />
            <div className="h-6 w-px bg-border hidden sm:block" />
            <PnlItem 
              name="Paper Bi" 
              pnl={biPnl}
              equity={biState?.equity ?? 0}
              hasUnrealized={(biState?.unrealizedPnl ?? 0) !== 0}
            />
            <div className="h-6 w-px bg-border hidden sm:block" />
            <PnlItem 
              name="Short Lab" 
              pnl={shortPnl}
              equity={shortLabState?.equity ?? 0}
              hasUnrealized={(shortLabState?.unrealizedPnl ?? 0) !== 0}
            />
            <div className="h-6 w-px bg-border hidden sm:block" />
            <div className="flex items-baseline gap-1.5">
              <span className="text-xs text-muted-foreground">Total P&L:</span>
              <span className={`text-sm font-bold font-mono ${totalPnl >= 0 ? "text-emerald-400 heartbeat-profit" : "text-red-400 heartbeat-loss"}`}>
                {totalPnl >= 0 ? "+" : ""}${totalPnl.toFixed(2)}
              </span>
            </div>
          </div>
        </CardContent>
      </Card>
    </div>
  );
}

function PnlItem({ name, pnl, equity, hasUnrealized }: {
  name: string;
  pnl: number;
  equity: number;
  hasUnrealized: boolean;
}) {
  const heartbeatClass = hasUnrealized ? (pnl >= 0 ? "heartbeat-profit" : "heartbeat-loss") : "";

  return (
    <div className="flex items-baseline gap-1.5">
      <span className="text-xs text-muted-foreground">{name}:</span>
      <span className={`text-sm font-bold font-mono ${pnl >= 0 ? "text-emerald-400" : "text-red-400"} ${heartbeatClass}`}>
        {pnl >= 0 ? "+" : ""}${pnl.toFixed(2)}
      </span>
      <span className="text-[10px] text-muted-foreground">
        (${equity.toFixed(0)})
      </span>
    </div>
  );
}
