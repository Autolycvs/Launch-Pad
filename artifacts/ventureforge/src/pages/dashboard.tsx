import { useGetDashboard, useListVentures } from "@workspace/api-client-react";
import { Card, CardContent, CardHeader, CardTitle } from "@/components/ui/card";
import { Button } from "@/components/ui/button";
import { Skeleton } from "@/components/ui/skeleton";
import { Link } from "wouter";
import { formatDistanceToNow } from "date-fns";

const stageColors: Record<string, string> = {
  ideation: "bg-blue-500/20 text-blue-300 border-blue-500/30",
  validation: "bg-yellow-500/20 text-yellow-300 border-yellow-500/30",
  mvp: "bg-purple-500/20 text-purple-300 border-purple-500/30",
  growth: "bg-green-500/20 text-green-300 border-green-500/30",
  scale: "bg-emerald-500/20 text-emerald-300 border-emerald-500/30",
};

const eventTypeIcons: Record<string, string> = {
  decision: "D",
  milestone: "M",
  agent_run: "A",
  integration: "I",
  note: "N",
};

const eventTypeColors: Record<string, string> = {
  decision: "bg-violet-500/20 text-violet-300",
  milestone: "bg-green-500/20 text-green-300",
  agent_run: "bg-blue-500/20 text-blue-300",
  integration: "bg-orange-500/20 text-orange-300",
  note: "bg-muted text-muted-foreground",
};

export default function Dashboard() {
  const { data: dashboard, isLoading, isError, refetch } = useGetDashboard();
  const { data: ventures } = useListVentures();

  const stats = [
    { label: "Ventures", value: dashboard?.totalVentures ?? 0, sublabel: "total projects", href: "/ventures" },
    { label: "Active Agents", value: dashboard?.activeAgents ?? 0, sublabel: "in swarm", href: "/agents" },
    { label: "Memory Entries", value: dashboard?.memoryEntries ?? 0, sublabel: "stored contexts", href: "/memory" },
    { label: "Integrations", value: dashboard?.connectedIntegrations ?? 0, sublabel: "connected tools", href: "/integrations" },
  ];

  return (
    <div className="p-6 space-y-6 max-w-7xl mx-auto">
      <div className="flex items-center justify-between">
        <div>
          <h1 className="text-2xl font-bold tracking-tight">Command Center</h1>
          <p className="text-muted-foreground text-sm mt-1">Strategic overview of your venture operations</p>
        </div>
        <div className="flex items-center gap-2">
          {isError ? (
            <span className="text-xs text-destructive">Service unavailable</span>
          ) : (
            <>
              <div className="w-2 h-2 rounded-full bg-green-400 animate-pulse" />
              <span className="text-xs text-muted-foreground">Live</span>
            </>
          )}
        </div>
      </div>

      {isError && (
        <div className="flex items-center justify-between p-4 bg-destructive/10 border border-destructive/20 rounded-lg">
          <div>
            <p className="text-sm font-medium text-destructive">Unable to load dashboard data</p>
            <p className="text-xs text-muted-foreground mt-0.5">The service is temporarily unavailable. Your data is safe.</p>
          </div>
          <Button size="sm" variant="outline" onClick={() => refetch()}>
            Retry
          </Button>
        </div>
      )}

      {/* Stats */}
      <div className="grid grid-cols-2 lg:grid-cols-4 gap-4">
        {stats.map((stat) => (
          <Link key={stat.label} href={stat.href}>
            <Card
              className="border-border/60 bg-card hover:bg-accent/30 transition-colors cursor-pointer group"
              data-testid={`stat-card-${stat.label.toLowerCase().replace(" ", "-")}`}
            >
              <CardContent className="p-5">
                {isLoading ? (
                  <Skeleton className="h-10 w-16 mb-1" />
                ) : (
                  <div className="text-3xl font-bold text-primary group-hover:text-primary/80 transition-colors">
                    {stat.value}
                  </div>
                )}
                <div className="text-sm font-medium mt-1">{stat.label}</div>
                <div className="text-xs text-muted-foreground">{stat.sublabel}</div>
              </CardContent>
            </Card>
          </Link>
        ))}
      </div>

      <div className="grid grid-cols-1 lg:grid-cols-3 gap-6">
        {/* Recent Activity */}
        <div className="lg:col-span-2">
          <Card className="border-border/60 bg-card">
            <CardHeader className="pb-3">
              <CardTitle className="text-sm font-semibold text-muted-foreground uppercase tracking-wider">
                Recent Activity
              </CardTitle>
            </CardHeader>
            <CardContent className="p-0">
              {isLoading ? (
                <div className="px-6 pb-4 space-y-3">
                  {[...Array(5)].map((_, i) => (
                    <Skeleton key={i} className="h-12 w-full" />
                  ))}
                </div>
              ) : dashboard?.recentActivity.length === 0 ? (
                <div className="px-6 pb-6 text-center">
                  <p className="text-muted-foreground text-sm py-8">No activity yet. Start by creating a venture.</p>
                </div>
              ) : (
                <div className="divide-y divide-border/40">
                  {dashboard?.recentActivity.map((item) => (
                    <div
                      key={item.id}
                      className="flex items-start gap-3 px-6 py-3 hover:bg-accent/20 transition-colors"
                      data-testid={`activity-item-${item.id}`}
                    >
                      <div
                        className={`flex-shrink-0 w-6 h-6 rounded text-xs font-bold flex items-center justify-center mt-0.5 ${eventTypeColors[item.type] ?? "bg-muted text-muted-foreground"}`}
                      >
                        {eventTypeIcons[item.type] ?? "E"}
                      </div>
                      <div className="flex-1 min-w-0">
                        <p className="text-sm font-medium truncate">{item.description}</p>
                        <div className="flex items-center gap-2 mt-0.5">
                          {item.ventureName && (
                            <span className="text-xs text-primary/70">{item.ventureName}</span>
                          )}
                          <span className="text-xs text-muted-foreground">
                            {formatDistanceToNow(new Date(item.createdAt), { addSuffix: true })}
                          </span>
                        </div>
                      </div>
                    </div>
                  ))}
                </div>
              )}
            </CardContent>
          </Card>
        </div>

        {/* Ventures by Stage */}
        <div className="space-y-4">
          <Card className="border-border/60 bg-card">
            <CardHeader className="pb-3">
              <CardTitle className="text-sm font-semibold text-muted-foreground uppercase tracking-wider">
                Ventures by Stage
              </CardTitle>
            </CardHeader>
            <CardContent className="space-y-2 pb-4">
              {isLoading ? (
                [...Array(4)].map((_, i) => <Skeleton key={i} className="h-8 w-full" />)
              ) : dashboard?.venturesByStage.length === 0 ? (
                <p className="text-muted-foreground text-sm text-center py-3">No ventures yet</p>
              ) : (
                dashboard?.venturesByStage.map((s) => (
                  <div key={s.stage} className="flex items-center justify-between">
                    <span
                      className={`text-xs font-medium px-2 py-0.5 rounded border capitalize ${stageColors[s.stage] ?? "bg-muted text-muted-foreground border-border"}`}
                    >
                      {s.stage}
                    </span>
                    <span className="text-sm font-semibold">{s.count}</span>
                  </div>
                ))
              )}
            </CardContent>
          </Card>

          <Card className="border-border/60 bg-card">
            <CardHeader className="pb-3">
              <CardTitle className="text-sm font-semibold text-muted-foreground uppercase tracking-wider">
                Recent Ventures
              </CardTitle>
            </CardHeader>
            <CardContent className="space-y-2 pb-4">
              {ventures?.slice(0, 3).map((v) => (
                <Link key={v.id} href={`/ventures/${v.id}`}>
                  <div
                    className="flex items-center justify-between p-2 rounded-md hover:bg-accent/30 cursor-pointer transition-colors"
                    data-testid={`venture-item-${v.id}`}
                  >
                    <span className="text-sm font-medium truncate">{v.name}</span>
                    <span className={`text-xs px-1.5 py-0.5 rounded capitalize ${stageColors[v.stage] ?? ""}`}>
                      {v.stage}
                    </span>
                  </div>
                </Link>
              ))}
              {(!ventures || ventures.length === 0) && !isLoading && (
                <p className="text-muted-foreground text-sm text-center py-3">No ventures yet</p>
              )}
            </CardContent>
          </Card>
        </div>
      </div>
    </div>
  );
}
