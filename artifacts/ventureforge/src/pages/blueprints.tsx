import { useState } from "react";
import {
  useListBlueprints,
  useCreateBlueprint,
  getListBlueprintsQueryKey,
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

const categoryColors: Record<string, string> = {
  strategy: "bg-violet-500/20 text-violet-300 border-violet-500/30",
  gtm: "bg-blue-500/20 text-blue-300 border-blue-500/30",
  ops: "bg-cyan-500/20 text-cyan-300 border-cyan-500/30",
  market_testing: "bg-amber-500/20 text-amber-300 border-amber-500/30",
  narrative: "bg-pink-500/20 text-pink-300 border-pink-500/30",
  micro_venture: "bg-emerald-500/20 text-emerald-300 border-emerald-500/30",
};

const categoryLabels: Record<string, string> = {
  strategy: "Strategy",
  gtm: "Go-to-Market",
  ops: "Operations",
  market_testing: "Market Testing",
  narrative: "Narrative",
  micro_venture: "Micro Venture",
};

const createSchema = z.object({
  title: z.string().min(1, "Title is required"),
  description: z.string().optional(),
  category: z.enum(["strategy", "gtm", "ops", "market_testing", "narrative", "micro_venture"]),
  author: z.string().min(1, "Author is required"),
  tags: z.string().optional(),
});

type CreateForm = z.infer<typeof createSchema>;

function PublishBlueprintDialog({ onClose }: { onClose: () => void }) {
  const qc = useQueryClient();
  const { toast } = useToast();
  const createBlueprint = useCreateBlueprint();

  const form = useForm<CreateForm>({
    resolver: zodResolver(createSchema),
    defaultValues: { title: "", description: "", category: "strategy", author: "", tags: "" },
  });

  const onSubmit = (values: CreateForm) => {
    const tags = values.tags ? values.tags.split(",").map((t) => t.trim()).filter(Boolean) : [];
    createBlueprint.mutate(
      { data: { ...values, tags } },
      {
        onSuccess: () => {
          qc.invalidateQueries({ queryKey: getListBlueprintsQueryKey() });
          toast({ title: "Blueprint published", description: "Your blueprint is live in the marketplace." });
          onClose();
        },
        onError: () => toast({ title: "Error", description: "Failed to publish blueprint.", variant: "destructive" }),
      },
    );
  };

  return (
    <Form {...form}>
      <form onSubmit={form.handleSubmit(onSubmit)} className="space-y-4">
        <FormField
          control={form.control}
          name="title"
          render={({ field }) => (
            <FormItem>
              <FormLabel>Blueprint Title</FormLabel>
              <FormControl>
                <Input placeholder="e.g. B2B SaaS GTM Playbook" {...field} data-testid="input-blueprint-title" />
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
                <Textarea placeholder="Describe what this blueprint does..." rows={3} {...field} />
              </FormControl>
              <FormMessage />
            </FormItem>
          )}
        />
        <div className="grid grid-cols-2 gap-4">
          <FormField
            control={form.control}
            name="category"
            render={({ field }) => (
              <FormItem>
                <FormLabel>Category</FormLabel>
                <Select onValueChange={field.onChange} defaultValue={field.value}>
                  <FormControl>
                    <SelectTrigger data-testid="select-blueprint-category">
                      <SelectValue />
                    </SelectTrigger>
                  </FormControl>
                  <SelectContent>
                    {Object.entries(categoryLabels).map(([v, l]) => (
                      <SelectItem key={v} value={v}>{l}</SelectItem>
                    ))}
                  </SelectContent>
                </Select>
                <FormMessage />
              </FormItem>
            )}
          />
          <FormField
            control={form.control}
            name="author"
            render={({ field }) => (
              <FormItem>
                <FormLabel>Author</FormLabel>
                <FormControl>
                  <Input placeholder="Your name or handle" {...field} />
                </FormControl>
                <FormMessage />
              </FormItem>
            )}
          />
        </div>
        <FormField
          control={form.control}
          name="tags"
          render={({ field }) => (
            <FormItem>
              <FormLabel>Tags (comma-separated)</FormLabel>
              <FormControl>
                <Input placeholder="e.g. b2b, saas, outbound" {...field} />
              </FormControl>
              <FormMessage />
            </FormItem>
          )}
        />
        <div className="flex justify-end gap-2 pt-2">
          <Button type="button" variant="outline" onClick={onClose}>Cancel</Button>
          <Button type="submit" disabled={createBlueprint.isPending} data-testid="button-publish-blueprint">
            {createBlueprint.isPending ? "Publishing..." : "Publish Blueprint"}
          </Button>
        </div>
      </form>
    </Form>
  );
}

export default function Blueprints() {
  const [open, setOpen] = useState(false);
  const [filterCat, setFilterCat] = useState<string>("all");
  const { data: blueprints, isLoading } = useListBlueprints();

  const filtered = filterCat === "all"
    ? blueprints
    : blueprints?.filter((b) => b.category === filterCat);

  return (
    <div className="p-6 space-y-6 max-w-7xl mx-auto">
      <div className="flex items-center justify-between">
        <div>
          <h1 className="text-2xl font-bold tracking-tight">Blueprint Marketplace</h1>
          <p className="text-muted-foreground text-sm mt-1">Strategy blueprints for LLM-native founders</p>
        </div>
        <Dialog open={open} onOpenChange={setOpen}>
          <DialogTrigger asChild>
            <Button data-testid="button-publish-new-blueprint">Publish Blueprint</Button>
          </DialogTrigger>
          <DialogContent className="sm:max-w-lg">
            <DialogHeader><DialogTitle>Publish Blueprint</DialogTitle></DialogHeader>
            <PublishBlueprintDialog onClose={() => setOpen(false)} />
          </DialogContent>
        </Dialog>
      </div>

      <div className="flex items-center gap-2 flex-wrap">
        {["all", ...Object.keys(categoryLabels)].map((cat) => (
          <Button
            key={cat}
            size="sm"
            variant={filterCat === cat ? "default" : "outline"}
            className="text-xs h-7"
            onClick={() => setFilterCat(cat)}
            data-testid={`filter-blueprint-${cat}`}
          >
            {cat === "all" ? "All" : categoryLabels[cat] ?? cat}
          </Button>
        ))}
      </div>

      {isLoading ? (
        <div className="grid grid-cols-1 md:grid-cols-2 lg:grid-cols-3 gap-4">
          {[...Array(6)].map((_, i) => <Skeleton key={i} className="h-48 w-full" />)}
        </div>
      ) : filtered?.length === 0 ? (
        <div className="flex flex-col items-center justify-center py-24 text-center">
          <div className="w-16 h-16 rounded-2xl bg-primary/10 flex items-center justify-center mb-4 text-2xl text-primary font-bold">B</div>
          <h3 className="text-lg font-semibold">No blueprints yet</h3>
          <p className="text-muted-foreground text-sm mt-1 max-w-xs">Publish the first strategy blueprint to the marketplace.</p>
          <Button className="mt-4" onClick={() => setOpen(true)}>Publish First Blueprint</Button>
        </div>
      ) : (
        <div className="grid grid-cols-1 md:grid-cols-2 lg:grid-cols-3 gap-4">
          {filtered?.map((bp) => (
            <Card key={bp.id} className="border-border/60 bg-card group hover:bg-card/80 transition-colors" data-testid={`card-blueprint-${bp.id}`}>
              <CardContent className="p-5 flex flex-col gap-3 h-full">
                <div className="flex items-start justify-between gap-2">
                  <h3 className="font-semibold text-sm leading-snug">{bp.title}</h3>
                  <span className={`text-xs px-1.5 py-0.5 rounded border flex-shrink-0 ${categoryColors[bp.category] ?? ""}`}>
                    {categoryLabels[bp.category] ?? bp.category}
                  </span>
                </div>
                {bp.description && (
                  <p className="text-xs text-muted-foreground leading-relaxed flex-1 line-clamp-3">{bp.description}</p>
                )}
                {bp.tags && bp.tags.length > 0 && (
                  <div className="flex gap-1 flex-wrap">
                    {bp.tags.map((t: string) => (
                      <span key={t} className="text-xs bg-primary/10 text-primary/80 px-1.5 py-0.5 rounded">{t}</span>
                    ))}
                  </div>
                )}
                <div className="flex items-center justify-between pt-1 text-xs text-muted-foreground">
                  <span>by {bp.author}</span>
                  <div className="flex items-center gap-2">
                    <span>{bp.usageCount} uses</span>
                    {bp.rating > 0 && <span>{bp.rating.toFixed(1)}</span>}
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
