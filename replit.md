# VentureForge

Strategic OS for Builders — an enterprise launch platform with AI agent swarms, memory layers, strategic timelines, and a blueprint marketplace for LLM-native founders.

## Run & Operate

- `pnpm --filter @workspace/api-server run dev` — run the API server (port 8080, proxied at /api)
- `pnpm run typecheck` — full typecheck across all packages
- `pnpm run build` — typecheck + build all packages
- `pnpm --filter @workspace/api-spec run codegen` — regenerate API hooks and Zod schemas from the OpenAPI spec
- `pnpm --filter @workspace/db run push` — push DB schema changes (dev only)
- Required env: `DATABASE_URL` — Postgres connection string
- Required env: `AI_INTEGRATIONS_OPENAI_BASE_URL`, `AI_INTEGRATIONS_OPENAI_API_KEY` — OpenAI via Replit AI Integrations

## Stack

- pnpm workspaces, Node.js 24, TypeScript 5.9
- Frontend: React + Vite, Tailwind CSS v4, shadcn/ui components, wouter routing, React Query
- API: Express 5 (port 8080)
- DB: PostgreSQL + Drizzle ORM
- Validation: Zod (`zod/v4`), `drizzle-zod`
- API codegen: Orval (from OpenAPI spec)
- Build: esbuild (CJS bundle)
- AI: OpenAI via Replit AI Integrations proxy

## Where things live

- `lib/api-spec/openapi.yaml` — OpenAPI spec (source of truth for all endpoints)
- `lib/api-zod/src/generated/api.ts` — Generated Zod schemas for server validation
- `lib/api-client-react/src/generated/api.ts` — Generated React Query hooks for frontend
- `lib/db/src/schema/` — Drizzle ORM schemas (ventures, agents, memory, timeline, integrations, blueprints)
- `artifacts/api-server/src/routes/` — Express route handlers
- `artifacts/ventureforge/src/pages/` — All frontend pages
- `artifacts/api-server/src/lib/strip-nulls.ts` — Utility to convert DB null → undefined before Zod parsing

## Architecture decisions

- Contract-first: OpenAPI spec drives both server validation (Zod) and client hooks (React Query) via Orval codegen. Never write API types by hand.
- stripNulls: DB returns `null` for optional fields, but Zod schemas use `.optional()` (not `.nullable()`). Always wrap DB results in `stripNulls()` before Zod `.parse()`.
- Dark-first theme: `:root` is already dark (deep space indigo). No `.dark` class needed — the app is always dark.
- Agent runs: `POST /api/agents/:id/run` calls OpenAI `gpt-5.2` with type-specific system prompts. Agent status transitions: idle → running → completed|error.
- All routes under `/api` prefix (mounted in Express app.ts).

## Product

- **Command Center (Dashboard)**: Real-time stats on ventures, agents, memory, integrations + recent activity feed
- **Ventures**: CRUD for venture portfolio with stage tracking (ideation → validation → mvp → growth → scale)
- **Agent Swarm**: Deploy and run AI agents (Strategy, Ops, Market Testing) powered by OpenAI
- **Memory Layer**: Store and search persistent venture context and knowledge
- **Strategic Timeline**: Record decisions, milestones, agent runs, and notes
- **Ecosystem Nodes (Integrations)**: Connect venture stack tools (Stripe, Notion, Webflow, etc.)
- **Blueprint Marketplace**: Community-published strategy blueprints

## User preferences

_None explicitly stated yet._

## Gotchas

- After adding routes, restart the API server workflow — it builds with esbuild on startup.
- `pnpm --filter @workspace/api-spec run codegen` regenerates `lib/api-zod/src/index.ts` — always verify it only exports `./generated/api` afterwards.
- Do NOT run `pnpm dev` at the workspace root — use `restart_workflow` instead.
- Agent `DELETE /api/agents/:id` route not yet implemented.

## Pointers

- See the `pnpm-workspace` skill for workspace structure, TypeScript setup, and package details
- See `lib/api-spec/openapi.yaml` before adding any new endpoints
