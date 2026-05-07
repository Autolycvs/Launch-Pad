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

const queryClient = new QueryClient({
  defaultOptions: {
    queries: {
      staleTime: 30_000,
      retry: 1,
    },
  },
});

function AppLayout() {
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
