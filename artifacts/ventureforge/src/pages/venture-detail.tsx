import { useState } from "react";
import { useRoute, Link } from "wouter";
import {
  useGetVenture,
  useGetVentureActivity,
  useListAgents,
  useListMemoryEntries,
  useListTimelineEvents,
  useUpdateVenture,
  getGetVentureQueryKey,
  getGetVentureActivityQueryKey,
  getListAgentsQueryKey,
  getListMemoryEntriesQueryKey,
  getListTimelineEventsQueryKey,
  getGetDashboardQueryKey,
} from "@workspace/api-client-react";
import { useQueryClient } from "@tanstack/react-query";
import { Card, CardContent, CardHeader, CardTitle } from "@/components/ui/card";
import { Button } from "@/components/ui/button";
import { Skeleton } from "@/components/ui/skeleton";
import { Tabs, TabsContent, TabsList, TabsTrigger } from "@/components/ui/tabs";
import { formatDistanceToNow, format } from "date-fns";
import { useToast } from "@/hooks/use-toast";
import { extractApiError } from "@/lib/api-error";

const stageColors: Record<string, string> = {
  ideation: "bg-blue-500/20 text-blue-300 border-blue-500/30",
  validation: "bg-yellow-500/20 text-yellow-300 border-yellow-500/30",
  mvp: "bg-purple-500/20 text-purple-300 border-purple-500/30",
  growth: "bg-green-500/20 text-green-300 border-green-500/30",
  scale: "bg-emerald-500/20 text-emerald-300 border-emerald-500/30",
};

const agentStatusColors: Record<string, string> = {
  idle: "bg-muted text-muted-foreground",
  running: "bg-blue-500/20 text-blue-300 agent-pulse",
  completed: "bg-green-500/20 text-green-300",
  error: "bg-red-500/20 text-red-300",
};

const eventTypeColors: Record<string, string> = {
  decision: "bg-violet-500/20 text-violet-300",
  milestone: "bg-green-500/20 text-green-300",
  agent_run: "bg-blue-500/20 text-blue-300",
  integration: "bg-orange-500/20 text-orange-300",
  note: "bg-muted text-muted-foreground",
};

const STAGES = ["ideation", "validation", "mvp", "growth", "scale"] as const;

export default function VentureDetail() {
  const [, params] = useRoute("/ventures/:id");
  const id = Number(params?.id);
  const isValidId = Number.isInteger(id) && id > 0;
  const { toast } = useToast();
  const qc = useQueryClient();

  const { data: venture, isLoading, isError, refetch } = useGetVenture(id, {
    query: { enabled: isValidId, queryKey: getGetVentureQueryKey(id) },
  });
  const { data: agents } = useListAgents(
    { ventureId: id },
    { query: { enabled: isValidId, queryKey: getListAgentsQueryKey({ ventureId: id }) } },
  );
  const { data: memory } = useListMemoryEntries(
    { ventureId: id },
    { query: { enabled: isValidId, queryKey: getListMemoryEntriesQueryKey({ ventureId: id }) } },
  );
  const { data: timeline } = useListTimelineEvents(
    { ventureId: id },
    { query: { enabled: isValidId, queryKey: getListTimelineEventsQueryKey({ ventureId: id }) } },
  );
  const { data: activity } = useGetVentureActivity(id, {
    query: { enabled: isValidId, queryKey: getGetVentureActivityQueryKey(id) },
  });

  const updateVenture = useUpdateVenture();
  const [stageOpen, setStageOpen] = useState(false);

  const handleStageChange = (stage: string) => {
    if (!venture) return;
    updateVenture.mutate(
      { id: venture.id, data: { stage: stage as typeof STAGES[number] } },
      {
        onSuccess: () => {
          qc.invalidateQueries({ queryKey: getGetVentureQueryKey(id) });
          qc.invalidateQueries({ queryKey: getGetDashboardQueryKey() });
          setStageOpen(false);
          toast({ title: "Stage updated", description: `Moved to ${stage}.` });
        },
        onError: (err) => toast({
          title: "Error",
          description: extractApiError(err, "Failed to update stage."),
          variant: "destructive",
        }),
      },
    );
  };

  if (!isValidId) {
    return (
      <div className="p-6 text-center">
        <p className="text-muted-foreground">Invalid venture ID.</p>
        <Link href="/ventures">
          <Button className="mt-4" variant="outline">Back to Ventures</Button>
        </Link>
      </div>
    );
  }

  if (isLoading) {
    return (
      <div className="p-6 space-y-4 max-w-7xl mx-auto">
        <Skeleton className="h-8 w-64" />
        <Skeleton className="h-4 w-96" />
        <Skeleton className="h-64 w-full" />
      </div>
    );
  }

  if (isError) {
    return (
      <div className="p-6 text-center max-w-md mx-auto mt-16">
        <div className="w-16 h-16 rounded-2xl bg-destructive/10 flex items-center justify-center mb-4 mx-auto">
          <span className="text-destructive text-2xl font-bold">!</span>
        </div>
        <h3 className="text-lg font-semibold">Unable to load venture</h3>
        <p className="text-muted-foreground text-sm mt-1 max-w-xs mx-auto">
          The service is temporarily unavailable. Check your connection and try again.
        </p>
        <div className="flex items-center justify-center gap-3 mt-6">
          <Link href="/ventures">
            <Button variant="outline">Back to Ventures</Button>
          </Link>
          <Button onClick={() => refetch()}>Retry</Button>
        </div>
      </div>
    );
  }

  if (!venture) {
    return (
      <div className="p-6 text-center">
        <p className="text-muted-foreground">Venture not found.</p>
        <Link href="/ventures">
          <Button className="mt-4" variant="outline">Back to Ventures</Button>
        </Link>
      </div>
    );
  }

  return (
    <div className="p-6 space-y-6 max-w-7xl mx-auto">
      <div className="flex items-start justify-between gap-4">
        <div className="min-w-0">
          <div className="flex items-center gap-2 mb-1">
            <Link href="/ventures">
              <span className="text-muted-foreground text-sm hover:text-foreground cursor-pointer">Ventures</span>
            </Link>
            <span className="text-muted-foreground text-sm">/</span>
            <span className="text-sm font-medium truncate">{venture.name}</span>
          </div>
          <h1 className="text-2xl font-bold tracking-tight">{venture.name}</h1>
          {venture.description && (
            <p className="text-muted-foreground text-sm mt-1 max-w-2xl">{venture.description}</p>
          )}
        </div>
        <div className="flex items-center gap-2 flex-shrink-0">
          <div className="relative">
            <button
              onClick={() => setStageOpen((o) => !o)}
              className={`text-xs px-2 py-1 rounded border capitalize cursor-pointer hover:opacity-80 transition-opacity ${stageColors[venture.stage] ?? ""}`}
            >
              {venture.stage}
            </button>
            {stageOpen && (
              <div className="absolute right-0 top-full mt-1 z-10 bg-card border border-border rounded-lg shadow-lg p-1 min-w-[120px]">
                {STAGES.map((s) => (
                  <button
                    key={s}
                    onClick={() => handleStageChange(s)}
                    disabled={s === venture.stage || updateVenture.isPending}
                    className={`w-full text-left text-xs px-2 py-1.5 rounded capitalize hover:bg-muted/60 disabled:opacity-40 disabled:cursor-default transition-colors ${s === venture.stage ? "text-primary font-medium" : ""}`}
                  >
                    {s}
                  </button>
                ))}
              </div>
            )}
          </div>
          <span className="text-xs text-muted-foreground">
            Created {formatDistanceToNow(new Date(venture.createdAt), { addSuffix: true })}
          </span>
        </div>
      </div>

      <div className="grid grid-cols-2 md:grid-cols-4 gap-3">
        {[
          { label: "Agents", value: agents?.length ?? 0 },
          { label: "Memory", value: memory?.length ?? 0 },
          { label: "Events", value: timeline?.length ?? 0 },
          { label: "Industry", value: venture.industry ?? "—" },
        ].map((m) => (
          <Card key={m.label} className="border-border/60 bg-card">
            <CardContent className="p-4">
              <div className="text-xl font-bold text-primary">{m.value}</div>
              <div className="text-xs text-muted-foreground mt-0.5">{m.label}</div>
            </CardContent>
          </Card>
        ))}
      </div>

      <Tabs defaultValue="agents">
        <TabsList className="bg-muted/40">
          <TabsTrigger value="agents" data-testid="tab-agents">Agents</TabsTrigger>
          <TabsTrigger value="memory" data-testid="tab-memory">Memory</TabsTrigger>
          <TabsTrigger value="timeline" data-testid="tab-timeline">Timeline</TabsTrigger>
          <TabsTrigger value="activity" data-testid="tab-activity">Activity</TabsTrigger>
        </TabsList>

        <TabsContent value="agents" className="mt-4">
          <Card className="border-border/60 bg-card">
            <CardHeader className="flex flex-row items-center justify-between pb-3">
              <CardTitle className="text-sm font-semibold text-muted-foreground uppercase tracking-wider">Agents</CardTitle>
              <Link href="/agents">
                <Button size="sm" variant="outline" className="text-xs">Manage Agents</Button>
              </Link>
            </CardHeader>
            <CardContent>
              {!agents?.length ? (
                <p className="text-sm text-muted-foreground text-center py-6">No agents deployed for this venture yet.</p>
              ) : (
                <div className="space-y-2">
                  {agents.map((a) => (
                    <div key={a.id} className="flex items-center justify-between p-3 rounded-lg bg-muted/20 border border-border/40" data-testid={`agent-row-${a.id}`}>
                      <div>
                        <p className="text-sm font-medium">{a.name}</p>
                        <p className="text-xs text-muted-foreground capitalize">{a.type.replace("_", " ")}</p>
                      </div>
                      <span className={`text-xs px-2 py-0.5 rounded capitalize ${agentStatusColors[a.status] ?? ""}`}>
                        {a.status}
                      </span>
                    </div>
                  ))}
                </div>
              )}
            </CardContent>
          </Card>
        </TabsContent>

        <TabsContent value="memory" className="mt-4">
          <Card className="border-border/60 bg-card">
            <CardHeader className="flex flex-row items-center justify-between pb-3">
              <CardTitle className="text-sm font-semibold text-muted-foreground uppercase tracking-wider">Memory Layer</CardTitle>
              <Link href="/memory">
                <Button size="sm" variant="outline" className="text-xs">Manage Memory</Button>
              </Link>
            </CardHeader>
            <CardContent>
              {!memory?.length ? (
                <p className="text-sm text-muted-foreground text-center py-6">No memory entries yet.</p>
              ) : (
                <div className="space-y-2">
                  {memory.slice(0, 5).map((m) => (
                    <div key={m.id} className="p-3 rounded-lg bg-muted/20 border border-border/40" data-testid={`memory-row-${m.id}`}>
                      <p className="text-sm font-medium">{m.title}</p>
                      <p className="text-xs text-muted-foreground mt-0.5 line-clamp-2">{m.content}</p>
                      <div className="flex gap-1 mt-1 flex-wrap">
                        {m.tags?.map((t: string) => (
                          <span key={t} className="text-xs bg-primary/10 text-primary/80 px-1.5 py-0.5 rounded">{t}</span>
                        ))}
                      </div>
                    </div>
                  ))}
                </div>
              )}
            </CardContent>
          </Card>
        </TabsContent>

        <TabsContent value="timeline" className="mt-4">
          <Card className="border-border/60 bg-card">
            <CardHeader className="pb-3">
              <CardTitle className="text-sm font-semibold text-muted-foreground uppercase tracking-wider">Strategic Timeline</CardTitle>
            </CardHeader>
            <CardContent>
              {!timeline?.length ? (
                <p className="text-sm text-muted-foreground text-center py-6">No timeline events yet.</p>
              ) : (
                <div className="relative pl-6 space-y-4">
                  <div className="absolute left-2 top-0 bottom-0 w-px bg-border/40" />
                  {timeline.map((e) => (
                    <div key={e.id} className="relative" data-testid={`timeline-event-${e.id}`}>
                      <div className={`absolute -left-4 w-2.5 h-2.5 rounded-full border border-border mt-1.5 ${eventTypeColors[e.eventType] ?? "bg-muted"}`} />
                      <div>
                        <p className="text-sm font-medium">{e.title}</p>
                        {e.description && <p className="text-xs text-muted-foreground mt-0.5">{e.description}</p>}
                        <p className="text-xs text-muted-foreground mt-1">
                          {format(new Date(e.occurredAt), "MMM d, yyyy")}
                          <span className={`ml-2 px-1.5 py-0.5 rounded text-xs capitalize ${eventTypeColors[e.eventType] ?? ""}`}>
                            {e.eventType.replace("_", " ")}
                          </span>
                        </p>
                      </div>
                    </div>
                  ))}
                </div>
              )}
            </CardContent>
          </Card>
        </TabsContent>

        <TabsContent value="activity" className="mt-4">
          <Card className="border-border/60 bg-card">
            <CardHeader className="pb-3">
              <CardTitle className="text-sm font-semibold text-muted-foreground uppercase tracking-wider">Recent Activity</CardTitle>
            </CardHeader>
            <CardContent>
              {!activity?.length ? (
                <p className="text-sm text-muted-foreground text-center py-6">No activity yet.</p>
              ) : (
                <div className="space-y-2">
                  {activity.map((a) => (
                    <div key={a.id} className="flex items-start gap-3 p-3 rounded-lg bg-muted/20" data-testid={`activity-row-${a.id}`}>
                      <span className={`text-xs px-1.5 py-0.5 rounded capitalize flex-shrink-0 mt-0.5 ${eventTypeColors[a.type] ?? ""}`}>
                        {a.type.replace("_", " ")}
                      </span>
                      <div>
                        <p className="text-sm">{a.description}</p>
                        <p className="text-xs text-muted-foreground mt-0.5">
                          {formatDistanceToNow(new Date(a.createdAt), { addSuffix: true })}
                        </p>
                      </div>
                    </div>
                  ))}
                </div>
              )}
            </CardContent>
          </Card>
        </TabsContent>
      </Tabs>
    </div>
  );
}
