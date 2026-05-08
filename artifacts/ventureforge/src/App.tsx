import { Switch, Route, Router as WouterRouter, Redirect } from "wouter";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { Toaster } from "@/components/ui/toaster";
import { TooltipProvider } from "@/components/ui/tooltip";
import Sidebar from "@/components/sidebar";
import Dashboard from "@/pages/dashboard";
import Ventures from "@/pages/ventures";
import VentureDetail from "@/pages/venture-detail";
import Agents from "@/pages/agents";
import Memory from "@/pages/memory";
import Timeline from "@/pages/timeline";
import Integrations from "@/pages/integrations";
import Blueprints from "@/pages/blueprints";
import NotFound from "@/pages/not-found";
import { useAuth } from "@workspace/replit-auth-web";

const queryClient = new QueryClient({
  defaultOptions: {
    queries: {
      staleTime: 30_000,
      retry: 1,
    },
  },
});

function LoginScreen() {
  const { login } = useAuth();
  return (
    <div className="flex h-screen items-center justify-center bg-background">
      <div className="flex flex-col items-center gap-6 text-center px-6">
        <div className="w-14 h-14 rounded-2xl bg-primary flex items-center justify-center">
          <span className="text-xl font-black text-primary-foreground">VF</span>
        </div>
        <div className="space-y-2">
          <h1 className="text-2xl font-bold tracking-tight">VentureForge</h1>
          <p className="text-sm text-muted-foreground max-w-xs">
            Strategic OS for Builders — AI agents, memory layers, and tactical timelines for founders.
          </p>
        </div>
        <button
          onClick={login}
          className="px-6 py-2.5 rounded-lg bg-primary text-primary-foreground text-sm font-semibold hover:bg-primary/90 transition-colors"
          data-testid="button-login"
        >
          Log in to VentureForge
        </button>
      </div>
    </div>
  );
}

function AppLayout() {
  const { isLoading, isAuthenticated } = useAuth();

  if (isLoading) {
    return (
      <div className="flex h-screen items-center justify-center bg-background">
        <div className="w-6 h-6 rounded-full border-2 border-primary border-t-transparent animate-spin" />
      </div>
    );
  }

  if (!isAuthenticated) {
    return <LoginScreen />;
  }

  return (
    <div className="flex h-screen overflow-hidden bg-background">
      <Sidebar />
      <main className="flex-1 overflow-y-auto">
        <Switch>
          <Route path="/">
            <Redirect to="/dashboard" />
          </Route>
          <Route path="/dashboard" component={Dashboard} />
          <Route path="/ventures" component={Ventures} />
          <Route path="/ventures/:id" component={VentureDetail} />
          <Route path="/agents" component={Agents} />
          <Route path="/memory" component={Memory} />
          <Route path="/timeline" component={Timeline} />
          <Route path="/integrations" component={Integrations} />
          <Route path="/blueprints" component={Blueprints} />
          <Route component={NotFound} />
        </Switch>
      </main>
    </div>
  );
}

function App() {
  return (
    <QueryClientProvider client={queryClient}>
      <TooltipProvider>
        <WouterRouter base={import.meta.env.BASE_URL.replace(/\/$/, "")}>
          <AppLayout />
        </WouterRouter>
        <Toaster />
      </TooltipProvider>
    </QueryClientProvider>
  );
}

export default App;
