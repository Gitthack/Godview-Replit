import { Switch, Route } from "wouter";
import { queryClient } from "./lib/queryClient";
import { QueryClientProvider } from "@tanstack/react-query";
import { Toaster } from "@/components/ui/toaster";
import { TooltipProvider } from "@/components/ui/tooltip";
import { Navigation } from "@/components/navigation";
import Watchlist from "@/pages/watchlist";
import PaperAccount from "@/pages/paper-account";
import PaperReady from "@/pages/paper-ready";
import PaperBi from "@/pages/paper-bi";
import ShortLab from "@/pages/short-lab";
import Daily from "@/pages/daily";
import Optimizer from "@/pages/optimizer";
import OptimizerPro from "@/pages/optimizer-pro";
import AutoDeploy from "@/pages/autodeploy";
import Audit from "@/pages/audit";
import NotFound from "@/pages/not-found";

function Router() {
  return (
    <Switch>
      <Route path="/" component={Watchlist} />
      <Route path="/paper" component={PaperAccount} />
      <Route path="/paper-ready" component={PaperReady} />
      <Route path="/paper-bi" component={PaperBi} />
      <Route path="/short-lab" component={ShortLab} />
      <Route path="/daily" component={Daily} />
      <Route path="/optimizer" component={Optimizer} />
      <Route path="/optimizer_pro" component={OptimizerPro} />
      <Route path="/autodeploy" component={AutoDeploy} />
      <Route path="/audit" component={Audit} />
      <Route component={NotFound} />
    </Switch>
  );
}

function App() {
  return (
    <QueryClientProvider client={queryClient}>
      <TooltipProvider>
        <div className="min-h-screen bg-background text-foreground">
          <Navigation />
          <Router />
        </div>
        <Toaster />
      </TooltipProvider>
    </QueryClientProvider>
  );
}

export default App;
