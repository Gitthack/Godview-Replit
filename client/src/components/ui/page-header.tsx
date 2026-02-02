import { Badge } from "@/components/ui/badge";

interface PageHeaderProps {
  icon: React.ComponentType<{ className?: string }>;
  title: string;
  subtitle?: string;
  badge?: {
    text: string;
    variant?: "default" | "success" | "warning" | "danger";
  };
  actions?: React.ReactNode;
}

export function PageHeader({ icon: Icon, title, subtitle, badge, actions }: PageHeaderProps) {
  const badgeVariants = {
    default: "bg-muted text-muted-foreground",
    success: "bg-emerald-500/20 text-emerald-400",
    warning: "bg-yellow-500/20 text-yellow-400",
    danger: "bg-red-500/20 text-red-400",
  };

  return (
    <div className="flex flex-col sm:flex-row sm:items-center sm:justify-between gap-3 sm:gap-4">
      <div className="flex items-center gap-3">
        <Icon className="w-6 h-6 text-primary" />
        <div>
          <div className="flex items-center gap-2">
            <h1 className="text-lg sm:text-xl font-semibold tracking-tight">{title}</h1>
            {badge && (
              <Badge className={`${badgeVariants[badge.variant || "default"]} border-0 text-[10px]`}>
                {badge.text}
              </Badge>
            )}
          </div>
          {subtitle && (
            <p className="text-xs sm:text-sm text-muted-foreground">{subtitle}</p>
          )}
        </div>
      </div>
      {actions && (
        <div className="flex items-center gap-2 flex-wrap">
          {actions}
        </div>
      )}
    </div>
  );
}
