import { useState, useRef, useEffect } from "react";
import {
  useListAgents,
  useCreateAgent,
  useGetSwarmStatus,
  useListVentures,
  getListAgentsQueryKey,
  getGetSwarmStatusQueryKey,
  getGetDashboardQueryKey,
} from "@workspace/api-client-react";
import { useQueryClient } from "@tanstack/react-query";
import { Card, CardContent } from "@/components/ui/card";
import { Button } from "@/components/ui/button";
import { Skeleton } from "@/components/ui/skeleton";
import { Textarea } from "@/components/ui/textarea";
import { Input } from "@/components/ui/input";
import {
  Dialog,
  DialogContent,
  DialogHeader,
  DialogTitle,
  DialogTrigger,
} from "@/components/ui/dialog";
import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from "@/components/ui/select";
import { useForm } from "react-hook-form";
import { zodResolver } from "@hookform/resolvers/zod";
import { Form, FormControl, FormField, FormItem, FormLabel, FormMessage } from "@/components/ui/form";
import { z } from "zod";
import { useToast } from "@/hooks/use-toast";
import { formatDistanceToNow } from "date-fns";
import { extractApiError } from "@/lib/api-error";

/**
 * If no SSE token is received for this many ms, abort the stream.
 * Guards against OpenAI connections that stall mid-output without closing.
 */
const SSE_INACTIVITY_TIMEOUT_MS = 30_000;

const agentStatusColors: Record<string, string> = {
  idle: "bg-muted/60 text-muted-foreground",
  running: "bg-blue-500/20 text-blue-300 agent-pulse",
  completed: "bg-green-500/20 text-green-300",
  error: "bg-red-500/20 text-red-300",
};

const agentTypeColors: Record<string, string> = {
  strategy: "bg-violet-500/20 text-violet-300 border-violet-500/30",
  ops: "bg-blue-500/20 text-blue-300 border-blue-500/30",
  market_testing: "bg-amber-500/20 text-amber-300 border-amber-500/30",
};

const createSchema = z.object({
  ventureId: z.number({ required_error: "Select a venture" }),
  name: z.string().min(1, "Name is required"),
  type: z.enum(["strategy", "ops", "market_testing"]),
  description: z.string().optional(),
});

type CreateForm = z.infer<typeof createSchema>;

function CreateAgentDialog({ onClose }: { onClose: () => void }) {
  const qc = useQueryClient();
  const { toast } = useToast();
  const createAgent = useCreateAgent();
  const { data: ventures } = useListVentures();

  const form = useForm<CreateForm>({
    resolver: zodResolver(createSchema as any),
    defaultValues: { name: "", type: "strategy", description: "" },
  });

  const onSubmit = (values: CreateForm) => {
    createAgent.mutate(
      { data: values },
      {
        onSuccess: () => {
          qc.invalidateQueries({ queryKey: getListAgentsQueryKey() });
          qc.invalidateQueries({ queryKey: getGetSwarmStatusQueryKey() });
          qc.invalidateQueries({ queryKey: getGetDashboardQueryKey() });
          toast({ title: "Agent deployed", description: `${values.name} is now in the swarm.` });
          onClose();
        },
        onError: (err) => toast({
          title: "Error",
          description: extractApiError(err, "Failed to create agent."),
          variant: "destructive",
        }),
      },
    );
  };

  return (
    <Form {...form}>
      <form onSubmit={form.handleSubmit(onSubmit)} className="space-y-4">
        <FormField
          control={form.control}
          name="ventureId"
          render={({ field }) => (
            <FormItem>
              <FormLabel>Venture</FormLabel>
              <Select onValueChange={(v) => field.onChange(Number(v))}>
                <FormControl>
                  <SelectTrigger data-testid="select-agent-venture">
                    <SelectValue placeholder="Select venture" />
                  </SelectTrigger>
                </FormControl>
                <SelectContent>
                  {ventures?.map((v) => (
                    <SelectItem key={v.id} value={String(v.id)}>{v.name}</SelectItem>
                  ))}
                </SelectContent>
              </Select>
              <FormMessage />
            </FormItem>
          )}
        />
        <FormField
          control={form.control}
          name="name"
          render={({ field }) => (
            <FormItem>
              <FormLabel>Agent Name</FormLabel>
              <FormControl>
                <Input placeholder="e.g. Market Analysis Alpha" {...field} data-testid="input-agent-name" />
              </FormControl>
              <FormMessage />
            </FormItem>
          )}
        />
        <FormField
          control={form.control}
          name="type"
          render={({ field }) => (
            <FormItem>
              <FormLabel>Agent Type</FormLabel>
              <Select onValueChange={field.onChange} defaultValue={field.value}>
                <FormControl>
                  <SelectTrigger data-testid="select-agent-type">
                    <SelectValue placeholder="Select type" />
                  </SelectTrigger>
                </FormControl>
                <SelectContent>
                  <SelectItem value="strategy">Strategy</SelectItem>
                  <SelectItem value="ops">Ops</SelectItem>
                  <SelectItem value="market_testing">Market Testing</SelectItem>
                </SelectContent>
              </Select>
              <FormMessage />
            </FormItem>
          )}
        />
        <FormField
          control={form.control}
          name="description"
          render={({ field }) => (
            <FormItem>
              <FormLabel>Description</FormLabel>
              <FormControl>
                <Textarea placeholder="What is this agent responsible for?" rows={2} {...field} />
              </FormControl>
              <FormMessage />
            </FormItem>
          )}
        />
        <div className="flex justify-end gap-2 pt-2">
          <Button type="button" variant="outline" onClick={onClose}>Cancel</Button>
          <Button type="submit" disabled={createAgent.isPending} data-testid="button-deploy-agent">
            {createAgent.isPending ? "Deploying..." : "Deploy Agent"}
          </Button>
        </div>
      </form>
    </Form>
  );
}

function RunAgentDialog({
  agentId,
  agentName,
  agentStatus,
  onClose,
}: {
  agentId: number;
  agentName: string;
  agentStatus: string;
  onClose: () => void;
}) {
  const qc = useQueryClient();
  const { toast } = useToast();
  const [prompt, setPrompt] = useState("");
  const [streamedOutput, setStreamedOutput] = useState<string | null>(null);
  const [isStreaming, setIsStreaming] = useState(false);
  const [isDone, setIsDone] = useState(false);
  const abortRef = useRef<AbortController | null>(null);
  const cancelledByUserRef = useRef(false);
  const outputRef = useRef<HTMLDivElement>(null);

  useEffect(() => {
    if (outputRef.current && isStreaming) {
      outputRef.current.scrollTop = outputRef.current.scrollHeight;
    }
  }, [streamedOutput, isStreaming]);

  const handleRun = async () => {
    if (!prompt.trim() || isStreaming) return;

    setStreamedOutput("");
    setIsStreaming(true);
    setIsDone(false);
    cancelledByUserRef.current = false;

    const abort = new AbortController();
    abortRef.current = abort;

    /**
     * Inactivity watchdog: if no SSE token arrives for SSE_INACTIVITY_TIMEOUT_MS
     * we abort the stream. This prevents the UI from hanging indefinitely when
     * the server stops sending tokens but doesn't close the connection.
     */
    let watchdogTimer: ReturnType<typeof setTimeout> | null = null;
    const resetWatchdog = () => {
      if (watchdogTimer) clearTimeout(watchdogTimer);
      watchdogTimer = setTimeout(() => {
        abort.abort();
      }, SSE_INACTIVITY_TIMEOUT_MS);
    };

    resetWatchdog(); // start watchdog before the fetch

    try {
      const response = await fetch(`/api/agents/${agentId}/run/stream`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ prompt }),
        signal: abort.signal,
      });

      if (!response.ok) {
        const errBody = await response.json().catch(() => ({}));
        throw new Error((errBody as { error?: string }).error ?? `HTTP ${response.status}`);
      }

      if (!response.body) throw new Error("No response body from server");

      const reader = response.body.getReader();
      const decoder = new TextDecoder();
      let buffer = "";
      let streamDone = false;

      while (!streamDone) {
        const { done, value } = await reader.read();
        if (done) break;

        resetWatchdog(); // reset on every chunk — any data keeps the connection alive
        buffer += decoder.decode(value, { stream: true });
        const lines = buffer.split("\n");
        buffer = lines.pop() ?? "";

        for (const line of lines) {
          if (!line.startsWith("data: ")) continue;
          const raw = line.slice(6).trim();
          if (!raw) continue;
          try {
            const parsed = JSON.parse(raw) as {
              token?: string;
              done?: boolean;
              error?: string;
              cancelled?: boolean;
            };
            if (parsed.token) {
              setStreamedOutput((prev) => (prev ?? "") + parsed.token);
            }
            if (parsed.done) {
              setIsDone(true);
              streamDone = true;
            }
            if (parsed.cancelled) {
              setIsDone(false);
              streamDone = true;
            }
            if (parsed.error) {
              throw new Error(parsed.error);
            }
          } catch (parseErr) {
            // Re-throw real errors (from parsed.error), ignore JSON parse failures
            if ((parseErr as Error)?.message && !(parseErr instanceof SyntaxError)) {
              throw parseErr;
            }
          }
        }
      }

      qc.invalidateQueries({ queryKey: getListAgentsQueryKey() });
      qc.invalidateQueries({ queryKey: getGetSwarmStatusQueryKey() });
      qc.invalidateQueries({ queryKey: getGetDashboardQueryKey() });
    } catch (err: unknown) {
      const isAbort = (err as Error)?.name === "AbortError";

      if (isAbort && cancelledByUserRef.current) {
        // Intentional user cancel — no error toast needed.
      } else if (isAbort) {
        // Watchdog fired: no data for SSE_INACTIVITY_TIMEOUT_MS.
        toast({
          title: "Agent timed out",
          description: `No response from the AI service for ${SSE_INACTIVITY_TIMEOUT_MS / 1000} seconds. The agent run has been stopped.`,
          variant: "destructive",
        });
        qc.invalidateQueries({ queryKey: getListAgentsQueryKey() });
        qc.invalidateQueries({ queryKey: getGetSwarmStatusQueryKey() });
      } else {
        const msg = (err as Error)?.message ?? "The agent encountered an error.";
        toast({ title: "Agent failed", description: msg, variant: "destructive" });
        qc.invalidateQueries({ queryKey: getListAgentsQueryKey() });
        qc.invalidateQueries({ queryKey: getGetSwarmStatusQueryKey() });
      }
    } finally {
      if (watchdogTimer) clearTimeout(watchdogTimer);
      setIsStreaming(false);
      abortRef.current = null;
    }
  };

  const handleCancel = () => {
    cancelledByUserRef.current = true;
    abortRef.current?.abort();
  };

  const alreadyRunning = agentStatus === "running" && !isStreaming;

  return (
    <div className="space-y-4">
      <p className="text-sm text-muted-foreground">
        Send a strategic prompt to <span className="text-foreground font-medium">{agentName}</span>.
      </p>

      {alreadyRunning && (
        <div className="flex items-center gap-2 p-3 bg-blue-500/10 border border-blue-500/20 rounded-lg">
          <span className="w-2 h-2 rounded-full bg-blue-400 animate-pulse flex-shrink-0" />
          <p className="text-sm text-blue-300">This agent is currently running. Wait for it to finish before sending a new prompt.</p>
        </div>
      )}

      <Textarea
        placeholder="e.g. Analyze our go-to-market strategy for the B2B SaaS segment..."
        rows={4}
        value={prompt}
        onChange={(e) => setPrompt(e.target.value)}
        disabled={isStreaming || alreadyRunning}
        data-testid="textarea-agent-prompt"
      />

      <div className="flex justify-end gap-2">
        {isStreaming ? (
          <Button variant="outline" onClick={handleCancel}>Cancel Run</Button>
        ) : (
          <Button variant="outline" onClick={onClose}>Close</Button>
        )}
        <Button
          onClick={handleRun}
          disabled={isStreaming || !prompt.trim() || alreadyRunning}
          data-testid="button-run-agent"
        >
          {isStreaming ? (
            <span className="flex items-center gap-2">
              <span className="w-2 h-2 rounded-full bg-current animate-pulse" />
              Thinking...
            </span>
          ) : "Run Agent"}
        </Button>
      </div>

      {streamedOutput !== null && (
        <div
          ref={outputRef}
          className="mt-2 p-4 bg-muted/30 border border-border/50 rounded-lg max-h-72 overflow-y-auto"
        >
          <p className="text-xs text-muted-foreground font-semibold mb-2 uppercase tracking-wider flex items-center gap-2">
            Agent Output
            {isStreaming && <span className="w-1.5 h-1.5 rounded-full bg-blue-400 animate-pulse" />}
            {isDone && <span className="text-green-400 normal-case font-normal tracking-normal text-xs">Complete</span>}
          </p>
          <div className="text-sm whitespace-pre-wrap leading-relaxed font-mono">
            {streamedOutput}
            {isStreaming && (
              <span className="inline-block w-0.5 h-[1em] bg-primary animate-pulse ml-0.5 align-text-bottom" />
            )}
          </div>
        </div>
      )}
    </div>
  );
}

export default function Agents() {
  const [createOpen, setCreateOpen] = useState(false);
  const [runAgent, setRunAgent] = useState<{ id: number; name: string; status: string } | null>(null);
  const { data: agents, isLoading, isError, refetch } = useListAgents();
  const { data: swarm } = useGetSwarmStatus();

  return (
    <div className="p-6 space-y-6 max-w-7xl mx-auto">
      <div className="flex items-center justify-between">
        <div>
          <h1 className="text-2xl font-bold tracking-tight">Agent Swarm</h1>
          <p className="text-muted-foreground text-sm mt-1">SwaaS — Strategy, Ops, and Market Testing agents</p>
        </div>
        <Dialog open={createOpen} onOpenChange={(o) => { if (!o) setCreateOpen(false); else setCreateOpen(true); }}>
          <DialogTrigger asChild>
            <Button data-testid="button-deploy-new-agent">Deploy Agent</Button>
          </DialogTrigger>
          <DialogContent key={createOpen ? "open" : "closed"}>
            <DialogHeader><DialogTitle>Deploy New Agent</DialogTitle></DialogHeader>
            <CreateAgentDialog onClose={() => setCreateOpen(false)} />
          </DialogContent>
        </Dialog>
      </div>

      {swarm && (
        <div className="grid grid-cols-2 md:grid-cols-5 gap-3">
          {[
            { label: "Total", value: swarm.totalAgents },
            { label: "Idle", value: swarm.idleAgents },
            { label: "Running", value: swarm.runningAgents },
            { label: "Completed", value: swarm.completedAgents },
            { label: "Errors", value: swarm.errorAgents },
          ].map((s) => (
            <Card key={s.label} className="border-border/60 bg-card">
              <CardContent className="p-4 text-center">
                <div className="text-2xl font-bold text-primary">{s.value}</div>
                <div className="text-xs text-muted-foreground mt-0.5">{s.label}</div>
              </CardContent>
            </Card>
          ))}
        </div>
      )}

      {isLoading ? (
        <div className="space-y-3">
          {[...Array(4)].map((_, i) => <Skeleton key={i} className="h-24 w-full" />)}
        </div>
      ) : isError ? (
        <div className="flex flex-col items-center justify-center py-24 text-center">
          <div className="w-16 h-16 rounded-2xl bg-destructive/10 flex items-center justify-center mb-4">
            <span className="text-destructive text-2xl font-bold">!</span>
          </div>
          <h3 className="text-lg font-semibold">Unable to load agents</h3>
          <p className="text-muted-foreground text-sm mt-1 max-w-xs">
            The service is temporarily unavailable. Check your connection and try again.
          </p>
          <Button className="mt-4" variant="outline" onClick={() => refetch()}>Retry</Button>
        </div>
      ) : agents?.length === 0 ? (
        <div className="flex flex-col items-center justify-center py-24 text-center">
          <div className="w-16 h-16 rounded-2xl bg-primary/10 flex items-center justify-center mb-4 text-2xl text-primary font-bold">A</div>
          <h3 className="text-lg font-semibold">No agents deployed</h3>
          <p className="text-muted-foreground text-sm mt-1 max-w-xs">Deploy your first AI agent to start strategic analysis.</p>
          <Button className="mt-4" onClick={() => setCreateOpen(true)}>Deploy First Agent</Button>
        </div>
      ) : (
        <div className="grid grid-cols-1 md:grid-cols-2 gap-4">
          {agents?.map((agent) => (
            <Card key={agent.id} className="border-border/60 bg-card group" data-testid={`card-agent-${agent.id}`}>
              <CardContent className="p-5">
                <div className="flex items-start justify-between gap-3">
                  <div className="min-w-0">
                    <div className="flex items-center gap-2 mb-1">
                      <h3 className="font-semibold text-sm truncate">{agent.name}</h3>
                      <span className={`text-xs px-1.5 py-0.5 rounded border capitalize flex-shrink-0 ${agentTypeColors[agent.type] ?? ""}`}>
                        {agent.type.replace("_", " ")}
                      </span>
                    </div>
                    {agent.description && (
                      <p className="text-xs text-muted-foreground">{agent.description}</p>
                    )}
                    {agent.lastRunAt && (
                      <p className="text-xs text-muted-foreground mt-1">
                        Last run {formatDistanceToNow(new Date(agent.lastRunAt), { addSuffix: true })}
                      </p>
                    )}
                  </div>
                  <span className={`text-xs px-2 py-0.5 rounded capitalize flex-shrink-0 ${agentStatusColors[agent.status] ?? ""}`}>
                    {agent.status}
                  </span>
                </div>
                {agent.lastOutput && (
                  <div className="mt-3 p-2.5 bg-muted/20 rounded text-xs text-muted-foreground line-clamp-3 font-mono">
                    {agent.lastOutput}
                  </div>
                )}
                <div className="flex justify-end mt-3">
                  <Button
                    size="sm"
                    className="text-xs"
                    disabled={agent.status === "running"}
                    onClick={() => setRunAgent({ id: agent.id, name: agent.name, status: agent.status })}
                    data-testid={`button-run-agent-${agent.id}`}
                  >
                    {agent.status === "running" ? (
                      <span className="flex items-center gap-1.5">
                        <span className="w-1.5 h-1.5 rounded-full bg-current animate-pulse" />
                        Running
                      </span>
                    ) : "Run Agent"}
                  </Button>
                </div>
              </CardContent>
            </Card>
          ))}
        </div>
      )}

      <Dialog open={!!runAgent} onOpenChange={(o) => !o && setRunAgent(null)}>
        <DialogContent className="sm:max-w-lg" key={runAgent?.id ?? "none"}>
          <DialogHeader>
            <DialogTitle>Run Agent</DialogTitle>
          </DialogHeader>
          {runAgent && (
            <RunAgentDialog
              agentId={runAgent.id}
              agentName={runAgent.name}
              agentStatus={runAgent.status}
              onClose={() => setRunAgent(null)}
            />
          )}
        </DialogContent>
      </Dialog>
    </div>
  );
}
