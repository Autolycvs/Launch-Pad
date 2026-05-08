import { useState } from "react";
import {
  useListVentures,
  useCreateVenture,
  useDeleteVenture,
  getListVenturesQueryKey,
  getGetDashboardQueryKey,
} from "@workspace/api-client-react";
import { useQueryClient } from "@tanstack/react-query";
import { Card, CardContent, CardHeader } from "@/components/ui/card";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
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
import { Textarea } from "@/components/ui/textarea";
import { Link } from "wouter";
import { formatDistanceToNow } from "date-fns";
import { z } from "zod";
import { useToast } from "@/hooks/use-toast";
import { extractApiError } from "@/lib/api-error";

const stageColors: Record<string, string> = {
  ideation: "bg-blue-500/20 text-blue-300 border-blue-500/30",
  validation: "bg-yellow-500/20 text-yellow-300 border-yellow-500/30",
  mvp: "bg-purple-500/20 text-purple-300 border-purple-500/30",
  growth: "bg-green-500/20 text-green-300 border-green-500/30",
  scale: "bg-emerald-500/20 text-emerald-300 border-emerald-500/30",
};

const statusColors: Record<string, string> = {
  active: "bg-green-500/20 text-green-300",
  paused: "bg-yellow-500/20 text-yellow-300",
  archived: "bg-muted text-muted-foreground",
};

const createSchema = z.object({
  name: z.string().min(1, "Name is required"),
  description: z.string().optional(),
  stage: z.enum(["ideation", "validation", "mvp", "growth", "scale"]),
  industry: z.string().optional(),
  targetMarket: z.string().optional(),
});

type CreateForm = z.infer<typeof createSchema>;

function CreateVentureDialog({ onClose }: { onClose: () => void }) {
  const qc = useQueryClient();
  const { toast } = useToast();
  const createVenture = useCreateVenture();

  const form = useForm<CreateForm>({
    resolver: zodResolver(createSchema as any),
    defaultValues: { name: "", description: "", stage: "ideation", industry: "", targetMarket: "" },
  });

  const onSubmit = (values: CreateForm) => {
    createVenture.mutate(
      { data: values },
      {
        onSuccess: () => {
          qc.invalidateQueries({ queryKey: getListVenturesQueryKey() });
          qc.invalidateQueries({ queryKey: getGetDashboardQueryKey() });
          toast({ title: "Venture created", description: `${values.name} is now live in your portfolio.` });
          onClose();
        },
        onError: (err) => toast({
          title: "Error",
          description: extractApiError(err, "Failed to create venture."),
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
          name="name"
          render={({ field }) => (
            <FormItem>
              <FormLabel>Venture Name</FormLabel>
              <FormControl>
                <Input placeholder="e.g. NexusAI" {...field} data-testid="input-venture-name" />
              </FormControl>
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
                <Textarea placeholder="What does this venture do?" className="resize-none" rows={3} {...field} />
              </FormControl>
              <FormMessage />
            </FormItem>
          )}
        />
        <div className="grid grid-cols-2 gap-4">
          <FormField
            control={form.control}
            name="stage"
            render={({ field }) => (
              <FormItem>
                <FormLabel>Stage</FormLabel>
                <Select onValueChange={field.onChange} defaultValue={field.value}>
                  <FormControl>
                    <SelectTrigger data-testid="select-stage">
                      <SelectValue placeholder="Select stage" />
                    </SelectTrigger>
                  </FormControl>
                  <SelectContent>
                    <SelectItem value="ideation">Ideation</SelectItem>
                    <SelectItem value="validation">Validation</SelectItem>
                    <SelectItem value="mvp">MVP</SelectItem>
                    <SelectItem value="growth">Growth</SelectItem>
                    <SelectItem value="scale">Scale</SelectItem>
                  </SelectContent>
                </Select>
                <FormMessage />
              </FormItem>
            )}
          />
          <FormField
            control={form.control}
            name="industry"
            render={({ field }) => (
              <FormItem>
                <FormLabel>Industry</FormLabel>
                <FormControl>
                  <Input placeholder="e.g. FinTech" {...field} />
                </FormControl>
                <FormMessage />
              </FormItem>
            )}
          />
        </div>
        <FormField
          control={form.control}
          name="targetMarket"
          render={({ field }) => (
            <FormItem>
              <FormLabel>Target Market</FormLabel>
              <FormControl>
                <Input placeholder="e.g. SMB founders in North America" {...field} />
              </FormControl>
              <FormMessage />
            </FormItem>
          )}
        />
        <div className="flex justify-end gap-2 pt-2">
          <Button type="button" variant="outline" onClick={onClose}>Cancel</Button>
          <Button type="submit" disabled={createVenture.isPending} data-testid="button-create-venture">
            {createVenture.isPending ? "Creating..." : "Create Venture"}
          </Button>
        </div>
      </form>
    </Form>
  );
}

export default function Ventures() {
  const [open, setOpen] = useState(false);
  const { data: ventures, isLoading, isError, refetch } = useListVentures();
  const qc = useQueryClient();
  const deleteVenture = useDeleteVenture();
  const { toast } = useToast();

  const handleDelete = (id: number, name: string) => {
    if (!confirm(`Delete "${name}"? This cannot be undone.`)) return;
    deleteVenture.mutate(
      { id },
      {
        onSuccess: () => {
          qc.invalidateQueries({ queryKey: getListVenturesQueryKey() });
          qc.invalidateQueries({ queryKey: getGetDashboardQueryKey() });
          toast({ title: "Venture deleted" });
        },
        onError: (err) => toast({
          title: "Error",
          description: extractApiError(err, "Failed to delete venture."),
          variant: "destructive",
        }),
      },
    );
  };

  return (
    <div className="p-6 space-y-6 max-w-7xl mx-auto">
      <div className="flex items-center justify-between">
        <div>
          <h1 className="text-2xl font-bold tracking-tight">Ventures</h1>
          <p className="text-muted-foreground text-sm mt-1">Your active venture portfolio</p>
        </div>
        <Dialog open={open} onOpenChange={setOpen}>
          <DialogTrigger asChild>
            <Button data-testid="button-new-venture">New Venture</Button>
          </DialogTrigger>
          <DialogContent className="sm:max-w-lg" key={open ? "open" : "closed"}>
            <DialogHeader>
              <DialogTitle>Create Venture</DialogTitle>
            </DialogHeader>
            <CreateVentureDialog onClose={() => setOpen(false)} />
          </DialogContent>
        </Dialog>
      </div>

      {isLoading ? (
        <div className="grid grid-cols-1 md:grid-cols-2 lg:grid-cols-3 gap-4">
          {[...Array(6)].map((_, i) => <Skeleton key={i} className="h-48 w-full" />)}
        </div>
      ) : isError ? (
        <div className="flex flex-col items-center justify-center py-24 text-center">
          <div className="w-16 h-16 rounded-2xl bg-destructive/10 flex items-center justify-center mb-4">
            <span className="text-destructive text-2xl font-bold">!</span>
          </div>
          <h3 className="text-lg font-semibold">Unable to load ventures</h3>
          <p className="text-muted-foreground text-sm mt-1 max-w-xs">
            The service is temporarily unavailable. Check your connection and try again.
          </p>
          <Button className="mt-4" variant="outline" onClick={() => refetch()}>Retry</Button>
        </div>
      ) : ventures?.length === 0 ? (
        <div className="flex flex-col items-center justify-center py-24 text-center">
          <div className="w-16 h-16 rounded-2xl bg-primary/10 flex items-center justify-center mb-4 text-2xl text-primary">V</div>
          <h3 className="text-lg font-semibold">No ventures yet</h3>
          <p className="text-muted-foreground text-sm mt-1 max-w-xs">Create your first venture to start building your strategic portfolio.</p>
          <Button className="mt-4" onClick={() => setOpen(true)}>Create First Venture</Button>
        </div>
      ) : (
        <div className="grid grid-cols-1 md:grid-cols-2 lg:grid-cols-3 gap-4">
          {ventures?.map((v) => (
            <Card
              key={v.id}
              className="border-border/60 bg-card hover:bg-card/80 transition-colors group"
              data-testid={`card-venture-${v.id}`}
            >
              <CardHeader className="pb-2">
                <div className="flex items-start justify-between gap-2">
                  <Link href={`/ventures/${v.id}`}>
                    <h3 className="font-semibold text-base hover:text-primary transition-colors cursor-pointer leading-tight">
                      {v.name}
                    </h3>
                  </Link>
                  <span className={`text-xs px-2 py-0.5 rounded capitalize flex-shrink-0 ${statusColors[v.status] ?? ""}`}>
                    {v.status}
                  </span>
                </div>
              </CardHeader>
              <CardContent className="space-y-3">
                {v.description && (
                  <p className="text-sm text-muted-foreground line-clamp-2">{v.description}</p>
                )}
                <div className="flex items-center gap-2 flex-wrap">
                  <span className={`text-xs px-2 py-0.5 rounded border capitalize ${stageColors[v.stage] ?? ""}`}>
                    {v.stage}
                  </span>
                  {v.industry && (
                    <span className="text-xs text-muted-foreground bg-muted/40 px-2 py-0.5 rounded">{v.industry}</span>
                  )}
                </div>
                {v.targetMarket && (
                  <p className="text-xs text-muted-foreground">Market: {v.targetMarket}</p>
                )}
                <div className="flex items-center justify-between pt-1">
                  <span className="text-xs text-muted-foreground">
                    {formatDistanceToNow(new Date(v.createdAt), { addSuffix: true })}
                  </span>
                  <div className="flex gap-1 opacity-0 group-hover:opacity-100 transition-opacity">
                    <Link href={`/ventures/${v.id}`}>
                      <Button size="sm" variant="ghost" className="h-7 text-xs" data-testid={`link-venture-${v.id}`}>
                        Open
                      </Button>
                    </Link>
                    <Button
                      size="sm"
                      variant="ghost"
                      className="h-7 text-xs text-destructive hover:text-destructive"
                      onClick={() => handleDelete(v.id, v.name)}
                      disabled={deleteVenture.isPending}
                      data-testid={`button-delete-venture-${v.id}`}
                    >
                      Delete
                    </Button>
                  </div>
                </div>
              </CardContent>
            </Card>
          ))}
        </div>
      )}
    </div>
  );
}
