import { useState } from "react";
import {
  useListAgents,
  useCreateAgent,
  useRunAgent,
  useGetSwarmStatus,
  useListVentures,
  getListAgentsQueryKey,
  getGetSwarmStatusQueryKey,
} from "@workspace/api-client-react";
import { useQueryClient } from "@tanstack/react-query";
import { Card, CardContent, CardHeader, CardTitle } from "@/components/ui/card";
import { Button } from "@/components/ui/button";
import { Skeleton } from "@/components/ui/skeleton";
import { Input } from "@/components/ui/input";
import { Textarea } from "@/components/ui/textarea";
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

const agentStatusColors: Record<string, string> = {
  idle: "bg-muted/60 text-muted-foreground",
  running: "bg-blue-500/20 text-blue-300",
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
    resolver: zodResolver(createSchema),
    defaultValues: { name: "", type: "strategy", description: "" },
  });

  const onSubmit = (values: CreateForm) => {
    createAgent.mutate(
      { data: values },
      {
        onSuccess: () => {
          qc.invalidateQueries({ queryKey: getListAgentsQueryKey() });
          qc.invalidateQueries({ queryKey: getGetSwarmStatusQueryKey() });
          toast({ title: "Agent deployed", description: `${values.name} is now in the swarm.` });
          onClose();
        },
        onError: () => toast({ title: "Error", description: "Failed to create agent.", variant: "destructive" }),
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

function RunAgentDialog({ agentId, agentName, onClose }: { agentId: number; agentName: string; onClose: () => void }) {
  const qc = useQueryClient();
  const { toast } = useToast();
  const runAgent = useRunAgent();
  const [prompt, setPrompt] = useState("");
  const [output, setOutput] = useState<string | null>(null);

  const handleRun = () => {
    if (!prompt.trim()) return;
    setOutput(null);
    runAgent.mutate(
      { id: agentId, data: { prompt } },
      {
        onSuccess: (result) => {
          setOutput(result.output);
          qc.invalidateQueries({ queryKey: getListAgentsQueryKey() });
          qc.invalidateQueries({ queryKey: getGetSwarmStatusQueryKey() });
        },
        onError: () => toast({ title: "Agent failed", description: "The agent encountered an error.", variant: "destructive" }),
      },
    );
  };

  return (
    <div className="space-y-4">
      <p className="text-sm text-muted-foreground">Send a strategic prompt to <span className="text-foreground font-medium">{agentName}</span>.</p>
      <Textarea
        placeholder="e.g. Analyze our go-to-market strategy for the B2B SaaS segment..."
        rows={4}
        value={prompt}
        onChange={(e) => setPrompt(e.target.value)}
        data-testid="textarea-agent-prompt"
      />
      <div className="flex justify-end gap-2">
        <Button variant="outline" onClick={onClose}>Cancel</Button>
        <Button onClick={handleRun} disabled={runAgent.isPending || !prompt.trim()} data-testid="button-run-agent">
          {runAgent.isPending ? "Running..." : "Run Agent"}
        </Button>
      </div>
      {output && (
        <div className="mt-4 p-4 bg-muted/30 border border-border/50 rounded-lg">
          <p className="text-xs text-muted-foreground font-semibold mb-2 uppercase tracking-wider">Agent Output</p>
          <div className="text-sm whitespace-pre-wrap leading-relaxed">{output}</div>
        </div>
      )}
    </div>
  );
}

export default function Agents() {
  const [createOpen, setCreateOpen] = useState(false);
  const [runAgentId, setRunAgentId] = useState<{ id: number; name: string } | null>(null);
  const { data: agents, isLoading } = useListAgents();
  const { data: swarm } = useGetSwarmStatus();

  return (
    <div className="p-6 space-y-6 max-w-7xl mx-auto">
      <div className="flex items-center justify-between">
        <div>
          <h1 className="text-2xl font-bold tracking-tight">Agent Swarm</h1>
          <p className="text-muted-foreground text-sm mt-1">SwaaS — Strategy, Ops, and Market Testing agents</p>
        </div>
        <Dialog open={createOpen} onOpenChange={setCreateOpen}>
          <DialogTrigger asChild>
            <Button data-testid="button-deploy-new-agent">Deploy Agent</Button>
          </DialogTrigger>
          <DialogContent>
            <DialogHeader><DialogTitle>Deploy New Agent</DialogTitle></DialogHeader>
            <CreateAgentDialog onClose={() => setCreateOpen(false)} />
          </DialogContent>
        </Dialog>
      </div>

      {/* Swarm Status */}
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

      {/* Agents List */}
      {isLoading ? (
        <div className="space-y-3">
          {[...Array(4)].map((_, i) => <Skeleton key={i} className="h-24 w-full" />)}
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
                  <div className="mt-3 p-2.5 bg-muted/20 rounded text-xs text-muted-foreground line-clamp-3">
                    {agent.lastOutput}
                  </div>
                )}
                <div className="flex justify-end mt-3">
                  <Button
                    size="sm"
                    className="text-xs"
                    onClick={() => setRunAgentId({ id: agent.id, name: agent.name })}
                    data-testid={`button-run-agent-${agent.id}`}
                  >
                    Run Agent
                  </Button>
                </div>
              </CardContent>
            </Card>
          ))}
        </div>
      )}

      {/* Run Agent Dialog */}
      <Dialog open={!!runAgentId} onOpenChange={(o) => !o && setRunAgentId(null)}>
        <DialogContent className="sm:max-w-lg">
          <DialogHeader>
            <DialogTitle>Run Agent</DialogTitle>
          </DialogHeader>
          {runAgentId && (
            <RunAgentDialog
              agentId={runAgentId.id}
              agentName={runAgentId.name}
              onClose={() => setRunAgentId(null)}
            />
          )}
        </DialogContent>
      </Dialog>
    </div>
  );
}
