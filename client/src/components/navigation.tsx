import { Link, useLocation } from "wouter";
import { useQuery } from "@tanstack/react-query";
import { Badge } from "@/components/ui/badge";
import { TrendingUp, Wallet, Zap, ArrowUpDown, Beaker, BarChart3, Settings2, Rocket, Shield, FlaskConical } from "lucide-react";

interface EnvInfo {
  env: "live" | "testnet";
  isTestnet: boolean;
}

const navItems = [
  { href: "/", id: "watchlist", icon: TrendingUp, label: "Watch", color: "" },
  { href: "/paper", id: "intel", icon: Wallet, label: "InTeL", color: "" },
  { href: "/paper-ready", id: "ready", icon: Zap, label: "20x", color: "" },
  { href: "/paper-bi", id: "bi", icon: ArrowUpDown, label: "Bi", color: "" },
  { href: "/short-lab", id: "short", icon: Beaker, label: "Short", color: "text-red-400" },
  { href: "/daily", id: "daily", icon: BarChart3, label: "P&L", color: "text-yellow-400" },
  { href: "/optimizer", id: "optim", icon: Settings2, label: "Opt", color: "text-cyan-400" },
  { href: "/optimizer_pro", id: "optimpro", icon: FlaskConical, label: "Pro", color: "text-emerald-400" },
  { href: "/autodeploy", id: "deploy", icon: Rocket, label: "Dep", color: "text-orange-400" },
  { href: "/audit", id: "audit", icon: Shield, label: "Aud", color: "text-purple-400" },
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
      <div className="max-w-7xl mx-auto">
        <div className="flex items-center h-14 gap-1 px-2">
          <div className="shrink-0 mr-1">
            <Badge 
              className={isTestnet 
                ? "bg-red-500 text-white animate-pulse" 
                : "bg-green-600 text-white"
              }
              data-testid="badge-env"
            >
              {isTestnet ? "TEST" : "LIVE"}
            </Badge>
          </div>

          <nav className="flex-1 overflow-x-auto scrollbar-hide">
            <div className="flex items-stretch gap-1">
              {navItems.map((item) => {
                const Icon = item.icon;
                const isActive = location === item.href;
                
                return (
                  <Link key={item.href} href={item.href}>
                    <div
                      className={`flex flex-col items-center justify-center px-3 py-1.5 rounded-md cursor-pointer transition-colors shrink-0 min-w-[48px] ${
                        isActive 
                          ? "bg-secondary text-secondary-foreground" 
                          : "hover:bg-accent hover:text-accent-foreground"
                      }`}
                      data-testid={`button-nav-${item.id}`}
                    >
                      <Icon className={`w-4 h-4 ${item.color}`} />
                      <span className="text-[10px] mt-0.5 whitespace-nowrap">{item.label}</span>
                    </div>
                  </Link>
                );
              })}
            </div>
          </nav>
          
          <div className="absolute right-0 top-0 bottom-0 w-8 bg-gradient-to-l from-background to-transparent pointer-events-none" />
        </div>
      </div>
    </header>
  );
}
