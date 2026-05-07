import { useState } from "react";
import {
  useListIntegrations,
  useCreateIntegration,
  useUpdateIntegration,
  useDeleteIntegration,
  getListIntegrationsQueryKey,
} from "@workspace/api-client-react";
import { useQueryClient } from "@tanstack/react-query";
import { Card, CardContent } from "@/components/ui/card";
import { Button } from "@/components/ui/button";
import { Skeleton } from "@/components/ui/skeleton";
import { useToast } from "@/hooks/use-toast";

const providerMeta: Record<string, { label: string; icon: string; description: string; color: string }> = {
  stripe: { label: "Stripe", icon: "S", description: "Payment processing and billing automation", color: "bg-indigo-500/20 text-indigo-300" },
  notion: { label: "Notion", icon: "N", description: "Knowledge base and documentation sync", color: "bg-gray-500/20 text-gray-300" },
  webflow: { label: "Webflow", icon: "W", description: "No-code website builder integration", color: "bg-blue-500/20 text-blue-300" },
  airtable: { label: "Airtable", icon: "A", description: "Database and spreadsheet automation", color: "bg-yellow-500/20 text-yellow-300" },
  framer: { label: "Framer", icon: "F", description: "Interactive prototype and site builder", color: "bg-purple-500/20 text-purple-300" },
  vercel: { label: "Vercel", icon: "V", description: "Frontend deployment and hosting", color: "bg-white/20 text-white/80" },
  github: { label: "GitHub", icon: "G", description: "Code repository and CI/CD workflows", color: "bg-orange-500/20 text-orange-300" },
  slack: { label: "Slack", icon: "SL", description: "Team communication and alerts", color: "bg-green-500/20 text-green-300" },
};

const statusColors: Record<string, string> = {
  connected: "bg-green-500/20 text-green-300",
  disconnected: "bg-muted text-muted-foreground",
  error: "bg-red-500/20 text-red-300",
};

const ALL_PROVIDERS = ["stripe", "notion", "webflow", "airtable", "framer", "vercel", "github", "slack"] as const;

export default function Integrations() {
  const qc = useQueryClient();
  const { toast } = useToast();
  const { data: integrations, isLoading } = useListIntegrations();
  const createIntegration = useCreateIntegration();
  const updateIntegration = useUpdateIntegration();
  const deleteIntegration = useDeleteIntegration();

  const connectedProviders = new Set(integrations?.map((i) => i.provider) ?? []);

  const handleConnect = (provider: string) => {
    const meta = providerMeta[provider];
    createIntegration.mutate(
      { data: { name: meta?.label ?? provider, provider: provider as any, description: meta?.description } },
      {
        onSuccess: (integration) => {
          updateIntegration.mutate(
            { id: integration.id, data: { status: "connected" } },
            {
              onSuccess: () => {
                qc.invalidateQueries({ queryKey: getListIntegrationsQueryKey() });
                toast({ title: "Integration connected", description: `${meta?.label} is now connected.` });
              },
            },
          );
        },
        onError: () => toast({ title: "Error", description: "Failed to connect.", variant: "destructive" }),
      },
    );
  };

  const handleDisconnect = (id: number, name: string) => {
    updateIntegration.mutate(
      { id, data: { status: "disconnected" } },
      {
        onSuccess: () => {
          qc.invalidateQueries({ queryKey: getListIntegrationsQueryKey() });
          toast({ title: `${name} disconnected` });
        },
      },
    );
  };

  const getIntegrationByProvider = (provider: string) =>
    integrations?.find((i) => i.provider === provider);

  return (
    <div className="p-6 space-y-6 max-w-7xl mx-auto">
      <div>
        <h1 className="text-2xl font-bold tracking-tight">Ecosystem Nodes</h1>
        <p className="text-muted-foreground text-sm mt-1">Plug-and-play integrations for your venture stack</p>
      </div>

      <div className="flex items-center gap-3">
        <div className="text-sm">
          <span className="font-semibold text-primary">{integrations?.filter((i) => i.status === "connected").length ?? 0}</span>
          <span className="text-muted-foreground"> of {ALL_PROVIDERS.length} connected</span>
        </div>
        <div className="h-2 flex-1 bg-muted/40 rounded-full overflow-hidden max-w-xs">
          <div
            className="h-full bg-primary rounded-full transition-all"
            style={{ width: `${((integrations?.filter((i) => i.status === "connected").length ?? 0) / ALL_PROVIDERS.length) * 100}%` }}
          />
        </div>
      </div>

      {isLoading ? (
        <div className="grid grid-cols-1 md:grid-cols-2 lg:grid-cols-4 gap-4">
          {[...Array(8)].map((_, i) => <Skeleton key={i} className="h-44 w-full" />)}
        </div>
      ) : (
        <div className="grid grid-cols-1 md:grid-cols-2 lg:grid-cols-4 gap-4">
          {ALL_PROVIDERS.map((provider) => {
            const meta = providerMeta[provider];
            const existing = getIntegrationByProvider(provider);
            const isConnected = existing?.status === "connected";

            return (
              <Card
                key={provider}
                className={`border-border/60 bg-card transition-all ${isConnected ? "ring-1 ring-primary/30" : ""}`}
                data-testid={`card-integration-${provider}`}
              >
                <CardContent className="p-5 flex flex-col gap-3 h-full">
                  <div className="flex items-center justify-between">
                    <div className={`w-10 h-10 rounded-xl flex items-center justify-center text-sm font-bold ${meta?.color ?? "bg-muted text-muted-foreground"}`}>
                      {meta?.icon ?? provider[0].toUpperCase()}
                    </div>
                    {existing && (
                      <span className={`text-xs px-2 py-0.5 rounded capitalize ${statusColors[existing.status] ?? ""}`}>
                        {existing.status}
                      </span>
                    )}
                  </div>
                  <div className="flex-1">
                    <h3 className="font-semibold text-sm">{meta?.label ?? provider}</h3>
                    <p className="text-xs text-muted-foreground mt-1 leading-relaxed">{meta?.description}</p>
                  </div>
                  <Button
                    size="sm"
                    variant={isConnected ? "outline" : "default"}
                    className="w-full text-xs"
                    onClick={() =>
                      isConnected && existing
                        ? handleDisconnect(existing.id, meta?.label ?? provider)
                        : handleConnect(provider)
                    }
                    disabled={createIntegration.isPending || updateIntegration.isPending}
                    data-testid={`button-${isConnected ? "disconnect" : "connect"}-${provider}`}
                  >
                    {isConnected ? "Disconnect" : "Connect"}
                  </Button>
                </CardContent>
              </Card>
            );
          })}
        </div>
      )}
    </div>
  );
}
