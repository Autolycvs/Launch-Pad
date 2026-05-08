import { useState, useDeferredValue } from "react";
import {
  useListMemoryEntries,
  useCreateMemoryEntry,
  useDeleteMemoryEntry,
  useListVentures,
  getListMemoryEntriesQueryKey,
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
import { formatDistanceToNow } from "date-fns";
import { extractApiError } from "@/lib/api-error";

const sourceColors: Record<string, string> = {
  manual: "bg-muted text-muted-foreground",
  agent: "bg-blue-500/20 text-blue-300",
  webhook: "bg-orange-500/20 text-orange-300",
  import: "bg-purple-500/20 text-purple-300",
};

const createSchema = z.object({
  ventureId: z.number({ required_error: "Select a venture" }),
  title: z.string().min(1, "Title is required"),
  content: z.string().min(1, "Content is required"),
  tags: z.string().optional(),
  source: z.enum(["manual", "agent", "webhook", "import"]).default("manual"),
});

type CreateForm = z.infer<typeof createSchema>;

function CreateMemoryDialog({ onClose }: { onClose: () => void }) {
  const qc = useQueryClient();
  const { toast } = useToast();
  const createEntry = useCreateMemoryEntry();
  const { data: ventures } = useListVentures();

  const form = useForm<CreateForm>({
    resolver: zodResolver(createSchema as any),
    defaultValues: { title: "", content: "", tags: "", source: "manual" },
  });

  const onSubmit = (values: CreateForm) => {
    const tags = values.tags ? values.tags.split(",").map((t) => t.trim()).filter(Boolean) : [];
    createEntry.mutate(
      { data: { ...values, tags } },
      {
        onSuccess: () => {
          qc.invalidateQueries({ queryKey: getListMemoryEntriesQueryKey() });
          qc.invalidateQueries({ queryKey: getGetDashboardQueryKey() });
          toast({ title: "Memory stored", description: "Entry added to the venture memory layer." });
          onClose();
        },
        onError: (err) => toast({
          title: "Error",
          description: extractApiError(err, "Failed to store memory."),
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
                  <SelectTrigger data-testid="select-memory-venture">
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
          name="title"
          render={({ field }) => (
            <FormItem>
              <FormLabel>Title</FormLabel>
              <FormControl>
                <Input placeholder="e.g. Competitor analysis — Q2 2026" {...field} data-testid="input-memory-title" />
              </FormControl>
              <FormMessage />
            </FormItem>
          )}
        />
        <FormField
          control={form.control}
          name="content"
          render={({ field }) => (
            <FormItem>
              <FormLabel>Content</FormLabel>
              <FormControl>
                <Textarea placeholder="Store strategic context, decisions, insights..." rows={4} {...field} />
              </FormControl>
              <FormMessage />
            </FormItem>
          )}
        />
        <div className="grid grid-cols-2 gap-4">
          <FormField
            control={form.control}
            name="tags"
            render={({ field }) => (
              <FormItem>
                <FormLabel>Tags (comma-separated)</FormLabel>
                <FormControl>
                  <Input placeholder="e.g. gtm, competitors" {...field} />
                </FormControl>
                <FormMessage />
              </FormItem>
            )}
          />
          <FormField
            control={form.control}
            name="source"
            render={({ field }) => (
              <FormItem>
                <FormLabel>Source</FormLabel>
                <Select onValueChange={field.onChange} defaultValue={field.value}>
                  <FormControl>
                    <SelectTrigger>
                      <SelectValue />
                    </SelectTrigger>
                  </FormControl>
                  <SelectContent>
                    <SelectItem value="manual">Manual</SelectItem>
                    <SelectItem value="agent">Agent</SelectItem>
                    <SelectItem value="webhook">Webhook</SelectItem>
                    <SelectItem value="import">Import</SelectItem>
                  </SelectContent>
                </Select>
                <FormMessage />
              </FormItem>
            )}
          />
        </div>
        <div className="flex justify-end gap-2 pt-2">
          <Button type="button" variant="outline" onClick={onClose}>Cancel</Button>
          <Button type="submit" disabled={createEntry.isPending} data-testid="button-store-memory">
            {createEntry.isPending ? "Storing..." : "Store Memory"}
          </Button>
        </div>
      </form>
    </Form>
  );
}

export default function Memory() {
  const [open, setOpen] = useState(false);
  const [searchInput, setSearchInput] = useState("");
  const search = useDeferredValue(searchInput);
  const qc = useQueryClient();
  const { toast } = useToast();

  const searchParams = search ? { search } : undefined;
  const { data: entries, isLoading, isError, refetch } = useListMemoryEntries(searchParams);
  const deleteEntry = useDeleteMemoryEntry();

  const handleDelete = (id: number) => {
    if (!confirm("Delete this memory entry?")) return;
    deleteEntry.mutate(
      { id },
      {
        onSuccess: () => {
          qc.invalidateQueries({ queryKey: getListMemoryEntriesQueryKey() });
          qc.invalidateQueries({ queryKey: getGetDashboardQueryKey() });
          toast({ title: "Memory entry deleted" });
        },
        onError: (err) => toast({
          title: "Error",
          description: extractApiError(err, "Failed to delete entry."),
          variant: "destructive",
        }),
      },
    );
  };

  return (
    <div className="p-6 space-y-6 max-w-7xl mx-auto">
      <div className="flex items-center justify-between">
        <div>
          <h1 className="text-2xl font-bold tracking-tight">Memory Layer</h1>
          <p className="text-muted-foreground text-sm mt-1">Persistent venture context and knowledge store</p>
        </div>
        <Dialog open={open} onOpenChange={setOpen}>
          <DialogTrigger asChild>
            <Button data-testid="button-store-new-memory">Store Memory</Button>
          </DialogTrigger>
          <DialogContent className="sm:max-w-lg" key={open ? "open" : "closed"}>
            <DialogHeader><DialogTitle>Store Memory Entry</DialogTitle></DialogHeader>
            <CreateMemoryDialog onClose={() => setOpen(false)} />
          </DialogContent>
        </Dialog>
      </div>

      <div className="max-w-sm">
        <Input
          placeholder="Search memory..."
          value={searchInput}
          onChange={(e) => setSearchInput(e.target.value)}
          type="search"
          data-testid="input-memory-search"
        />
      </div>

      {isLoading ? (
        <div className="space-y-3">
          {[...Array(5)].map((_, i) => <Skeleton key={i} className="h-28 w-full" />)}
        </div>
      ) : isError ? (
        <div className="flex flex-col items-center justify-center py-24 text-center">
          <div className="w-16 h-16 rounded-2xl bg-destructive/10 flex items-center justify-center mb-4">
            <span className="text-destructive text-2xl font-bold">!</span>
          </div>
          <h3 className="text-lg font-semibold">Unable to load memory entries</h3>
          <p className="text-muted-foreground text-sm mt-1 max-w-xs">
            The service is temporarily unavailable. Check your connection and try again.
          </p>
          <Button className="mt-4" variant="outline" onClick={() => refetch()}>Retry</Button>
        </div>
      ) : entries?.length === 0 ? (
        <div className="flex flex-col items-center justify-center py-24 text-center">
          <div className="w-16 h-16 rounded-2xl bg-primary/10 flex items-center justify-center mb-4 text-2xl text-primary font-bold">M</div>
          <h3 className="text-lg font-semibold">{search ? "No results found" : "No memory entries"}</h3>
          <p className="text-muted-foreground text-sm mt-1 max-w-xs">
            {search ? `No entries match "${search}". Try a different search term.` : "Store strategic context, decisions, and insights for your ventures."}
          </p>
          {!search && <Button className="mt-4" onClick={() => setOpen(true)}>Store First Memory</Button>}
        </div>
      ) : (
        <div className="space-y-3">
          {entries?.map((entry) => (
            <Card key={entry.id} className="border-border/60 bg-card group" data-testid={`card-memory-${entry.id}`}>
              <CardContent className="p-5">
                <div className="flex items-start justify-between gap-3">
                  <div className="min-w-0 flex-1">
                    <div className="flex items-center gap-2 mb-1">
                      <h3 className="font-semibold text-sm">{entry.title}</h3>
                      <span className={`text-xs px-1.5 py-0.5 rounded capitalize flex-shrink-0 ${sourceColors[entry.source] ?? ""}`}>
                        {entry.source}
                      </span>
                    </div>
                    <p className="text-sm text-muted-foreground line-clamp-3">{entry.content}</p>
                    {entry.tags && entry.tags.length > 0 && (
                      <div className="flex gap-1 mt-2 flex-wrap">
                        {entry.tags.map((t: string) => (
                          <span key={t} className="text-xs bg-primary/10 text-primary/80 px-1.5 py-0.5 rounded">{t}</span>
                        ))}
                      </div>
                    )}
                    <p className="text-xs text-muted-foreground mt-2">
                      {formatDistanceToNow(new Date(entry.createdAt), { addSuffix: true })}
                    </p>
                  </div>
                  <Button
                    size="sm"
                    variant="ghost"
                    className="opacity-0 group-hover:opacity-100 transition-opacity text-destructive hover:text-destructive text-xs h-7 flex-shrink-0"
                    onClick={() => handleDelete(entry.id)}
                    disabled={deleteEntry.isPending}
                    data-testid={`button-delete-memory-${entry.id}`}
                  >
                    Delete
                  </Button>
                </div>
              </CardContent>
            </Card>
          ))}
        </div>
      )}
    </div>
  );
}
