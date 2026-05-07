import { Link, useLocation } from "wouter";
import { cn } from "@/lib/utils";

const NAV_ITEMS = [
  { href: "/dashboard", label: "Dashboard", short: "DB" },
  { href: "/ventures", label: "Ventures", short: "VE" },
  { href: "/agents", label: "Agent Swarm", short: "AG" },
  { href: "/memory", label: "Memory Layer", short: "ML" },
  { href: "/timeline", label: "Timeline", short: "TL" },
  { href: "/integrations", label: "Integrations", short: "IN" },
  { href: "/blueprints", label: "Blueprints", short: "BP" },
];

export default function Sidebar() {
  const [location] = useLocation();

  return (
    <aside className="w-56 flex-shrink-0 flex flex-col border-r border-border/60 bg-sidebar h-screen sticky top-0">
      {/* Logo */}
      <div className="px-5 py-5 border-b border-sidebar-border/60">
        <div className="flex items-center gap-2.5">
          <div className="w-7 h-7 rounded-lg bg-primary flex items-center justify-center flex-shrink-0">
            <span className="text-xs font-black text-primary-foreground">VF</span>
          </div>
          <div>
            <div className="text-sm font-bold leading-tight tracking-tight">VentureForge</div>
            <div className="text-xs text-muted-foreground leading-tight">Strategic OS</div>
          </div>
        </div>
      </div>

      {/* Nav */}
      <nav className="flex-1 px-3 py-4 space-y-0.5 overflow-y-auto">
        <p className="text-xs text-muted-foreground/60 font-semibold uppercase tracking-widest px-2 mb-3">Core Modules</p>
        {NAV_ITEMS.map((item) => {
          const isActive = location === item.href || location.startsWith(item.href + "/");
          return (
            <Link key={item.href} href={item.href}>
              <div
                className={cn(
                  "flex items-center gap-3 px-2 py-2 rounded-md text-sm font-medium cursor-pointer transition-colors group",
                  isActive
                    ? "bg-primary/15 text-primary"
                    : "text-sidebar-foreground/70 hover:bg-sidebar-accent hover:text-sidebar-foreground",
                )}
                data-testid={`nav-${item.label.toLowerCase().replace(" ", "-")}`}
              >
                <div
                  className={cn(
                    "w-5 h-5 rounded text-xs font-bold flex items-center justify-center flex-shrink-0 transition-colors",
                    isActive
                      ? "bg-primary text-primary-foreground"
                      : "bg-sidebar-accent text-muted-foreground group-hover:bg-primary/20 group-hover:text-primary",
                  )}
                >
                  {item.short}
                </div>
                {item.label}
                {isActive && (
                  <div className="ml-auto w-1 h-1 rounded-full bg-primary flex-shrink-0" />
                )}
              </div>
            </Link>
          );
        })}
      </nav>

      {/* Footer */}
      <div className="px-5 py-4 border-t border-sidebar-border/60">
        <div className="text-xs text-muted-foreground/50">
          <span className="font-medium text-muted-foreground/70">VentureForge</span> vNext
        </div>
        <div className="text-xs text-muted-foreground/40 mt-0.5">Modular Architecture</div>
      </div>
    </aside>
  );
}
