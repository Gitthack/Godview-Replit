import { Link, useLocation } from "wouter";
import { Button } from "@/components/ui/button";
import { TrendingUp, Wallet, Activity, Zap, ArrowUpDown, Beaker, BarChart3, Settings2, Rocket } from "lucide-react";

export function Navigation() {
  const [location] = useLocation();

  return (
    <header className="sticky top-0 z-50 border-b border-border bg-background/95 backdrop-blur supports-[backdrop-filter]:bg-background/60">
      <div className="max-w-7xl mx-auto px-4 md:px-6">
        <div className="flex items-center justify-between h-14">
          <div className="flex items-center gap-2">
            <div className="p-1.5 rounded-md bg-primary/10">
              <Activity className="w-5 h-5 text-primary" />
            </div>
            <span className="font-semibold text-sm">GodViews</span>
          </div>

          <nav className="flex items-center gap-1">
            <Link href="/">
              <Button
                variant={location === "/" ? "secondary" : "ghost"}
                size="sm"
                className="gap-2"
                data-testid="nav-watchlist"
              >
                <TrendingUp className="w-4 h-4" />
                <span className="hidden sm:inline">Watchlist</span>
              </Button>
            </Link>
            <Link href="/paper">
              <Button
                variant={location === "/paper" ? "secondary" : "ghost"}
                size="sm"
                className="gap-2"
                data-testid="nav-paper-account"
              >
                <Wallet className="w-4 h-4" />
                <span className="hidden sm:inline">InTeL</span>
              </Button>
            </Link>
            <Link href="/paper-ready">
              <Button
                variant={location === "/paper-ready" ? "secondary" : "ghost"}
                size="sm"
                className="gap-2"
                data-testid="nav-paper-ready"
              >
                <Zap className="w-4 h-4" />
                <span className="hidden sm:inline">1K 20x</span>
              </Button>
            </Link>
            <Link href="/paper-bi">
              <Button
                variant={location === "/paper-bi" ? "secondary" : "ghost"}
                size="sm"
                className="gap-2"
                data-testid="nav-paper-bi"
              >
                <ArrowUpDown className="w-4 h-4" />
                <span className="hidden sm:inline">Bi 20x</span>
              </Button>
            </Link>
            <Link href="/short-lab">
              <Button
                variant={location === "/short-lab" ? "secondary" : "ghost"}
                size="sm"
                className="gap-2"
                data-testid="nav-short-lab"
              >
                <Beaker className="w-4 h-4 text-red-400" />
                <span className="hidden sm:inline">Short Lab</span>
              </Button>
            </Link>
            <Link href="/daily">
              <Button
                variant={location === "/daily" ? "secondary" : "ghost"}
                size="sm"
                className="gap-2"
                data-testid="nav-daily"
              >
                <BarChart3 className="w-4 h-4 text-yellow-400" />
                <span className="hidden sm:inline">Daily</span>
              </Button>
            </Link>
            <Link href="/optimizer">
              <Button
                variant={location === "/optimizer" ? "secondary" : "ghost"}
                size="sm"
                className="gap-2"
                data-testid="nav-optimizer"
              >
                <Settings2 className="w-4 h-4 text-cyan-400" />
                <span className="hidden sm:inline">Optimizer</span>
              </Button>
            </Link>
            <Link href="/autodeploy">
              <Button
                variant={location === "/autodeploy" ? "secondary" : "ghost"}
                size="sm"
                className="gap-2"
                data-testid="nav-autodeploy"
              >
                <Rocket className="w-4 h-4 text-orange-400" />
                <span className="hidden sm:inline">Deploy</span>
              </Button>
            </Link>
          </nav>
        </div>
      </div>
    </header>
  );
}
