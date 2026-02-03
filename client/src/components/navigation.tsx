import { Link, useLocation } from "wouter";
import { useQuery } from "@tanstack/react-query";
import { Button } from "@/components/ui/button";
import { Badge } from "@/components/ui/badge";
import { Tooltip, TooltipContent, TooltipTrigger } from "@/components/ui/tooltip";
import { TrendingUp, Wallet, Activity, Zap, ArrowUpDown, Beaker, BarChart3, Settings2, Rocket, Shield } from "lucide-react";

interface EnvInfo {
  env: "live" | "testnet";
  isTestnet: boolean;
}

const navItems = [
  { href: "/", icon: TrendingUp, label: "Watchlist", color: "" },
  { href: "/paper", icon: Wallet, label: "InTeL", color: "" },
  { href: "/paper-ready", icon: Zap, label: "1K 20x", color: "" },
  { href: "/paper-bi", icon: ArrowUpDown, label: "Bi 20x", color: "" },
  { href: "/short-lab", icon: Beaker, label: "Short Lab", color: "text-red-400" },
  { href: "/daily", icon: BarChart3, label: "Daily P&L", color: "text-yellow-400" },
  { href: "/optimizer", icon: Settings2, label: "Optimizer", color: "text-cyan-400" },
  { href: "/autodeploy", icon: Rocket, label: "Deploy", color: "text-orange-400" },
  { href: "/audit", icon: Shield, label: "Audit", color: "text-purple-400" },
];

export function Navigation() {
  const [location] = useLocation();
  
  const { data: envInfo } = useQuery<EnvInfo>({
    queryKey: ["/api/audit/env"],
    refetchInterval: 30000,
  });
  
  const isTestnet = envInfo?.isTestnet ?? false;

  return (
    <header className="sticky top-0 z-50 border-b border-border bg-background/95 backdrop-blur supports-[backdrop-filter]:bg-background/60">
      <div className="max-w-7xl mx-auto px-2 sm:px-4 md:px-6">
        <div className="flex items-center justify-between h-12 sm:h-14">
          <div className="flex items-center gap-2 shrink-0">
            <Badge 
              className={`text-xs px-2 py-0.5 ${isTestnet 
                ? "bg-red-500 text-white animate-pulse" 
                : "bg-green-600 text-white"
              }`}
              data-testid="badge-env"
            >
              {isTestnet ? "TESTNET" : "LIVE"}
            </Badge>
          </div>

          <nav className="flex items-center overflow-x-auto scrollbar-hide">
            <div className="flex items-center gap-0.5 sm:gap-1">
              {navItems.map((item) => {
                const Icon = item.icon;
                const isActive = location === item.href;
                
                return (
                  <Tooltip key={item.href}>
                    <TooltipTrigger asChild>
                      <Link href={item.href}>
                        <Button
                          variant={isActive ? "secondary" : "ghost"}
                          size="icon"
                          className="h-8 w-8 sm:h-9 sm:w-auto sm:px-3 sm:gap-2"
                          data-testid={`nav-${item.href.replace("/", "") || "watchlist"}`}
                        >
                          <Icon className={`w-4 h-4 shrink-0 ${item.color}`} />
                          <span className="hidden sm:inline text-xs">{item.label}</span>
                        </Button>
                      </Link>
                    </TooltipTrigger>
                    <TooltipContent side="bottom" className="sm:hidden">
                      <p>{item.label}</p>
                    </TooltipContent>
                  </Tooltip>
                );
              })}
            </div>
          </nav>
        </div>
      </div>
    </header>
  );
}
