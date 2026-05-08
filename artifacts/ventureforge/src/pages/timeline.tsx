import { useState } from "react";
import {
  useListTimelineEvents,
  useCreateTimelineEvent,
  useListVentures,
  getListTimelineEventsQueryKey,
  getGetDashboardQueryKey,
} from "@workspace/api-client-react";
import { useQueryClient } from "@tanstack/react-query";
import { Card, CardContent } from "@/components/ui/card";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Textarea } from "@/components/ui/textarea";
import { Skeleton } from "@/components/ui/skeleton";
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
import { format, formatDistanceToNow } from "date-fns";
import { extractApiError } from "@/lib/api-error";

const eventTypeColors: Record<string, string> = {
  decision: "text-violet-300 border-violet-500/40 bg-violet-500/10",
  milestone: "text-green-300 border-green-500/40 bg-green-500/10",
  agent_run: "text-blue-300 border-blue-500/40 bg-blue-500/10",
  integration: "text-orange-300 border-orange-500/40 bg-orange-500/10",
  note: "text-muted-foreground border-border bg-muted/30",
};

const eventTypeLabels: Record<string, string> = {
  decision: "Decision",
  milestone: "Milestone",
  agent_run: "Agent Run",
  integration: "Integration",
  note: "Note",
};

const dotColors: Record<string, string> = {
  milestone: "bg-green-400",
  decision: "bg-violet-400",
  agent_run: "bg-blue-400",
  integration: "bg-orange-400",
  note: "bg-muted-foreground",
};

const createSchema = z.object({
  ventureId: z.number({ required_error: "Select a venture" }),
  eventType: z.enum(["decision", "milestone", "agent_run", "integration", "note"]),
  title: z.string().min(1, "Title is required"),
  description: z.string().optional(),
});

type CreateForm = z.infer<typeof createSchema>;

function CreateEventDialog({ onClose }: { onClose: () => void }) {
  const qc = useQueryClient();
  const { toast } = useToast();
  const createEvent = useCreateTimelineEvent();
  const { data: ventures } = useListVentures();

  const form = useForm<CreateForm>({
    resolver: zodResolver(createSchema as any),
    defaultValues: { title: "", description: "", eventType: "note" },
  });

  const onSubmit = (values: CreateForm) => {
    createEvent.mutate(
      { data: { ...values, occurredAt: new Date().toISOString() } },
      {
        onSuccess: () => {
          qc.invalidateQueries({ queryKey: getListTimelineEventsQueryKey() });
          qc.invalidateQueries({ queryKey: getGetDashboardQueryKey() });
          toast({ title: "Event recorded", description: "Timeline event saved." });
          onClose();
        },
        onError: (err) => toast({
          title: "Error",
          description: extractApiError(err, "Failed to record event."),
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
                  <SelectTrigger data-testid="select-timeline-venture">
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
        <div className="grid grid-cols-2 gap-4">
          <FormField
            control={form.control}
            name="eventType"
            render={({ field }) => (
              <FormItem>
                <FormLabel>Event Type</FormLabel>
                <Select onValueChange={field.onChange} defaultValue={field.value}>
                  <FormControl>
                    <SelectTrigger data-testid="select-event-type">
                      <SelectValue />
                    </SelectTrigger>
                  </FormControl>
                  <SelectContent>
                    <SelectItem value="decision">Decision</SelectItem>
                    <SelectItem value="milestone">Milestone</SelectItem>
                    <SelectItem value="agent_run">Agent Run</SelectItem>
                    <SelectItem value="integration">Integration</SelectItem>
                    <SelectItem value="note">Note</SelectItem>
                  </SelectContent>
                </Select>
                <FormMessage />
              </FormItem>
            )}
          />
          <FormField
            control={form.control}
            name="title"
            render={({ field }) => (
              <FormItem>
                <FormLabel>Title</FormLabel>
                <FormControl>
                  <Input placeholder="Event title" {...field} data-testid="input-event-title" />
                </FormControl>
                <FormMessage />
              </FormItem>
            )}
          />
        </div>
        <FormField
          control={form.control}
          name="description"
          render={({ field }) => (
            <FormItem>
              <FormLabel>Description</FormLabel>
              <FormControl>
                <Textarea placeholder="Describe what happened..." rows={3} {...field} />
              </FormControl>
              <FormMessage />
            </FormItem>
          )}
        />
        <div className="flex justify-end gap-2 pt-2">
          <Button type="button" variant="outline" onClick={onClose}>Cancel</Button>
          <Button type="submit" disabled={createEvent.isPending} data-testid="button-record-event">
            {createEvent.isPending ? "Recording..." : "Record Event"}
          </Button>
        </div>
      </form>
    </Form>
  );
}

export default function Timeline() {
  const [open, setOpen] = useState(false);
  const [filterType, setFilterType] = useState<string>("all");
  const { data: events, isLoading, isError, refetch } = useListTimelineEvents();
  const { data: ventures } = useListVentures();

  const ventureNames: Record<number, string> = {};
  ventures?.forEach((v) => { ventureNames[v.id] = v.name; });

  const filtered = filterType === "all"
    ? events
    : events?.filter((e) => e.eventType === filterType);

  return (
    <div className="p-6 space-y-6 max-w-7xl mx-auto">
      <div className="flex items-center justify-between">
        <div>
          <h1 className="text-2xl font-bold tracking-tight">Strategic Timeline</h1>
          <p className="text-muted-foreground text-sm mt-1">Execution recorder — every decision, milestone, and event</p>
        </div>
        <Dialog open={open} onOpenChange={setOpen}>
          <DialogTrigger asChild>
            <Button data-testid="button-record-event-new">Record Event</Button>
          </DialogTrigger>
          <DialogContent className="sm:max-w-lg" key={open ? "open" : "closed"}>
            <DialogHeader><DialogTitle>Record Timeline Event</DialogTitle></DialogHeader>
            <CreateEventDialog onClose={() => setOpen(false)} />
          </DialogContent>
        </Dialog>
      </div>

      <div className="flex items-center gap-2 flex-wrap">
        {["all", "decision", "milestone", "agent_run", "integration", "note"].map((t) => (
          <Button
            key={t}
            size="sm"
            variant={filterType === t ? "default" : "outline"}
            className="text-xs h-7 capitalize"
            onClick={() => setFilterType(t)}
            data-testid={`filter-${t}`}
          >
            {t === "all" ? "All" : eventTypeLabels[t] ?? t}
          </Button>
        ))}
      </div>

      {isLoading ? (
        <div className="space-y-4">
          {[...Array(5)].map((_, i) => <Skeleton key={i} className="h-20 w-full" />)}
        </div>
      ) : isError ? (
        <div className="flex flex-col items-center justify-center py-24 text-center">
          <div className="w-16 h-16 rounded-2xl bg-destructive/10 flex items-center justify-center mb-4">
            <span className="text-destructive text-2xl font-bold">!</span>
          </div>
          <h3 className="text-lg font-semibold">Unable to load timeline</h3>
          <p className="text-muted-foreground text-sm mt-1 max-w-xs">
            The service is temporarily unavailable. Check your connection and try again.
          </p>
          <Button className="mt-4" variant="outline" onClick={() => refetch()}>Retry</Button>
        </div>
      ) : filtered?.length === 0 ? (
        <div className="flex flex-col items-center justify-center py-24 text-center">
          <div className="w-16 h-16 rounded-2xl bg-primary/10 flex items-center justify-center mb-4 text-2xl text-primary font-bold">T</div>
          <h3 className="text-lg font-semibold">No events recorded</h3>
          <p className="text-muted-foreground text-sm mt-1 max-w-xs">Start recording strategic decisions, milestones, and events.</p>
          <Button className="mt-4" onClick={() => setOpen(true)}>Record First Event</Button>
        </div>
      ) : (
        <div className="relative pl-8">
          <div className="absolute left-3 top-0 bottom-0 w-px bg-border/40" />
          <div className="space-y-5">
            {filtered?.map((event) => (
              <div key={event.id} className="relative" data-testid={`timeline-event-${event.id}`}>
                <div className={`absolute -left-[1.45rem] w-3 h-3 rounded-full border-2 border-background mt-2 ${dotColors[event.eventType] ?? "bg-muted-foreground"}`} />
                <Card className="border-border/60 bg-card ml-2">
                  <CardContent className="p-4">
                    <div className="flex items-start justify-between gap-3">
                      <div className="min-w-0">
                        <div className="flex items-center gap-2 mb-1">
                          <span className={`text-xs px-1.5 py-0.5 rounded border capitalize flex-shrink-0 ${eventTypeColors[event.eventType] ?? ""}`}>
                            {eventTypeLabels[event.eventType] ?? event.eventType}
                          </span>
                          {ventureNames[event.ventureId] && (
                            <span className="text-xs text-primary/70">{ventureNames[event.ventureId]}</span>
                          )}
                        </div>
                        <h3 className="font-semibold text-sm">{event.title}</h3>
                        {event.description && (
                          <p className="text-xs text-muted-foreground mt-1">{event.description}</p>
                        )}
                      </div>
                      <div className="text-right flex-shrink-0">
                        <p className="text-xs font-medium">{format(new Date(event.occurredAt), "MMM d, yyyy")}</p>
                        <p className="text-xs text-muted-foreground">
                          {formatDistanceToNow(new Date(event.occurredAt), { addSuffix: true })}
                        </p>
                      </div>
                    </div>
                  </CardContent>
                </Card>
              </div>
            ))}
          </div>
        </div>
      )}
    </div>
  );
}
