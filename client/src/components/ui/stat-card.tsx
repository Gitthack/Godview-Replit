import { Card, CardContent } from "@/components/ui/card";

interface StatCardProps {
  title: string;
  value: React.ReactNode;
  subtitle?: string;
  icon: React.ComponentType<{ className?: string }>;
  variant?: "default" | "success" | "danger" | "warning";
  testId?: string;
  isLive?: boolean;
}

export function StatCard({ title, value, subtitle, icon: Icon, variant = "default", testId, isLive }: StatCardProps) {
  const variants = {
    default: "bg-card",
    success: "bg-emerald-500/10 border-emerald-500/20",
    danger: "bg-red-500/10 border-red-500/20",
    warning: "bg-yellow-500/10 border-yellow-500/20",
  };
  
  const iconColors = {
    default: "text-muted-foreground",
    success: "text-emerald-400",
    danger: "text-red-400",
    warning: "text-yellow-400",
  };
  
  const heartbeatClass = isLive 
    ? (variant === "success" ? "heartbeat-profit" : variant === "danger" ? "heartbeat-loss" : "") 
    : "";

  return (
    <Card className={variants[variant]} data-testid={testId}>
      <CardContent className="p-3 sm:p-4">
        <div className="flex items-center gap-2 sm:gap-3">
          <div className={`p-1.5 sm:p-2 rounded-md ${variant === "default" ? "bg-muted" : "bg-transparent"}`}>
            <Icon className={`w-4 h-4 sm:w-5 sm:h-5 ${iconColors[variant]}`} />
          </div>
          <div className="min-w-0 flex-1">
            <div className="text-[10px] sm:text-xs text-muted-foreground truncate">{title}</div>
            <div className={`text-sm sm:text-lg font-bold font-mono truncate ${heartbeatClass}`}>{value}</div>
            {subtitle && <div className="text-[9px] sm:text-[10px] text-muted-foreground truncate">{subtitle}</div>}
          </div>
        </div>
      </CardContent>
    </Card>
  );
}
