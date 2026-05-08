# VentureForge

Strategic OS for Builders — an enterprise launch platform with AI agent swarms, memory layers, strategic timelines, and a blueprint marketplace for LLM-native founders.

## Fresh Setup (clean machine)

Follow these steps in order on a new clone:

```bash
# 1. Install dependencies (requires pnpm ≥10, Node.js ≥24, Linux x64)
pnpm install

# 2. Set required environment secrets (see section below)

# 3. Apply the database schema
pnpm --filter @workspace/db run push

# 4. Seed demo data (idempotent — safe to re-run, skips if data exists)
pnpm --filter @workspace/db run seed

# 5. Start services via the Replit workflow buttons, or:
pnpm --filter @workspace/api-server run dev      # API on port 8080
pnpm --filter @workspace/ventureforge run dev    # Frontend on port 18612
```

> The post-merge script (`scripts/post-merge.sh`) runs steps 1, 3, and 4 automatically after task merges in Replit.

## Run & Operate

- `pnpm --filter @workspace/api-server run dev` — build + run API server (esbuild → node dist/)
- `pnpm --filter @workspace/ventureforge run dev` — run Vite dev server
- `pnpm run typecheck` — full typecheck across all packages
- `pnpm run build` — typecheck + build all packages
- `pnpm --filter @workspace/api-spec run codegen` — regenerate API hooks and Zod schemas from the OpenAPI spec (only needed when `lib/api-spec/openapi.yaml` changes)
- `pnpm --filter @workspace/db run push` — push DB schema changes (dev only)
- `pnpm --filter @workspace/db run seed` — seed demo data (idempotent)

## Environment Variables

### Required — must be set before first boot

| Variable | Where set | Description |
|---|---|---|
| `DATABASE_URL` | Replit Database secret | PostgreSQL connection string. Server hard-crashes if missing. |
| `SESSION_SECRET` | Replit Secret | 256-bit random value used to HMAC-sign session cookies. Server hard-crashes if missing. Generate with: `openssl rand -hex 32`. |
| `AI_INTEGRATIONS_OPENAI_BASE_URL` | Replit AI Integration | Replit proxy base URL for OpenAI. Without it, agent runs target `api.openai.com` and fail. Server logs a warning on boot if absent. |
| `AI_INTEGRATIONS_OPENAI_API_KEY` | Replit AI Integration | API key for the OpenAI proxy. Defaults to `"placeholder"` which always returns 401. Server logs a warning on boot if absent. |

### Injected by workflow config — do not set manually

| Variable | Value | Description |
|---|---|---|
| `PORT` | `8080` (API), `18612` (frontend) | Set by `artifact.toml` per service. Both servers hard-crash if missing. |
| `BASE_PATH` | `/` | Vite base path, set by `artifact.toml`. Vite hard-crashes if missing. |
| `NODE_ENV` | `development` / `production` | Set in `dev`/`build` scripts. Defaults gracefully if absent. |

### Optional

| Variable | Default | Description |
|---|---|---|
| `LOG_LEVEL` | `"info"` | Pino log level for the API server. |
| `REPL_ID` | _(absent outside Replit)_ | When present, enables `@replit/vite-plugin-cartographer` and `devBanner` in the Vite dev server. Safe to leave unset outside Replit. |


## Stack

- pnpm workspaces, Node.js 24, TypeScript 5.9
- Frontend: React + Vite, Tailwind CSS v4, shadcn/ui components, wouter routing, React Query
- API: Express 5 (port 8080)
- DB: PostgreSQL + Drizzle ORM
- Validation: Zod (`zod/v4`), `drizzle-zod`
- API codegen: Orval (from OpenAPI spec)
- Build: esbuild (CJS bundle for API, Vite for frontend)
- AI: OpenAI via Replit AI Integrations proxy

## Where things live

- `lib/api-spec/openapi.yaml` — OpenAPI spec (source of truth for all endpoints)
- `lib/api-zod/src/generated/api.ts` — Generated Zod schemas for server validation
- `lib/api-client-react/src/generated/api.ts` — Generated React Query hooks for frontend
- `lib/db/src/schema/` — Drizzle ORM schemas (ventures, agents, memory, timeline, integrations, blueprints)
- `lib/db/src/seed.ts` — Idempotent demo data seed script
- `artifacts/api-server/src/routes/` — Express route handlers
- `artifacts/ventureforge/src/pages/` — All frontend pages
- `artifacts/api-server/src/lib/strip-nulls.ts` — Utility to convert DB null → undefined before Zod parsing

## Architecture decisions

- Contract-first: OpenAPI spec drives both server validation (Zod) and client hooks (React Query) via Orval codegen. Never write API types by hand. Generated files are committed so codegen does not need to run on fresh clone — only re-run it when `openapi.yaml` changes.
- stripNulls: DB returns `null` for optional fields, but Zod schemas use `.optional()` (not `.nullable()`). Always wrap DB results in `stripNulls()` before Zod `.parse()`.
- Dark-first theme: `:root` is already dark (deep space indigo). No `.dark` class needed — the app is always dark.
- Agent runs: `POST /api/agents/:id/run` and `POST /api/agents/:id/run/stream` call OpenAI `gpt-5.2` (Replit AI proxy alias — not a standard OpenAI model name) with type-specific system prompts. Agent status transitions: idle → running → completed|error.
- All routes under `/api` prefix (mounted in Express app.ts).
- esbuild platform: only `linux-x64` is included. All other platforms are explicitly excluded in `pnpm-workspace.yaml`. This project cannot be developed on macOS or Windows without removing those overrides.

## Product

- **Command Center (Dashboard)**: Real-time stats on ventures, agents, memory, integrations + recent activity feed
- **Ventures**: CRUD for venture portfolio with stage tracking (ideation → validation → mvp → growth → scale)
- **Agent Swarm**: Deploy and run AI agents (Strategy, Ops, Market Testing) powered by OpenAI; streaming SSE endpoint available at `POST /api/agents/:id/run/stream`
- **Memory Layer**: Store and search persistent venture context and knowledge
- **Strategic Timeline**: Record decisions, milestones, agent runs, and notes
- **Ecosystem Nodes (Integrations)**: Connect venture stack tools (Stripe, Notion, Webflow, etc.)
- **Blueprint Marketplace**: Community-published strategy blueprints with one-click agent deployment

## User preferences

_None explicitly stated yet._

## Gotchas

- After adding routes, restart the `artifacts/api-server: API Server` workflow — it rebuilds with esbuild on every `dev` start.
- `pnpm --filter @workspace/api-spec run codegen` regenerates `lib/api-zod/src/index.ts`. The orval `zod` target uses `mode: "single"` so it does NOT overwrite `index.ts`. If it ever gets regenerated with a bad barrel, fix it to only contain: `export * from "./generated/api";`
- Do NOT run `pnpm dev` at the workspace root — use `restart_workflow` instead.
- `AI_INTEGRATIONS_OPENAI_BASE_URL` being undefined does NOT crash the server — it only silently routes agent calls to `api.openai.com`. Watch for the warning logged at startup.
- The seed script is idempotent: it checks for existing ventures and exits without inserting if data already exists. To fully reset, truncate all tables first then re-run seed.
- `SESSION_SECRET` is required. The server hard-crashes at boot if it is absent. Rotate it by updating the Replit Secret — all active sessions are immediately invalidated (users must re-login). No DB changes are needed.

## Pointers

- See the `pnpm-workspace` skill for workspace structure, TypeScript setup, and package details
- See `lib/api-spec/openapi.yaml` before adding any new endpoints
