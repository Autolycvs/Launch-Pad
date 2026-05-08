# VentureForge — Dependency Failure Matrix

**Generated:** 2026-05-08  
**Test suite:** `pnpm --filter @workspace/scripts run failure-injection` (28 tests)  
**Environment:** Node 24, Express 5, PostgreSQL 16, React + Vite, OpenAI via Replit AI proxy

---

## How to read this document

| Column | Meaning |
|--------|---------|
| **Layer** | Where in the stack the failure is injected |
| **Failure mode** | What breaks and how it was simulated |
| **Detection** | What mechanism surfaces the failure |
| **User-visible behavior** | What the user sees (never a blank screen or silent failure) |
| **State consistency** | Is the DB/in-process state correct after recovery? |
| **Observability** | What appears in logs / metrics |
| **Degraded mode** | What still works while the failure persists |
| **Test ID** | Corresponding automated test |

---

## 1. HTTP / Input Validation Layer

| Failure mode | Detection | User-visible behavior | State consistency | Observability | Degraded mode | Test |
|---|---|---|---|---|---|---|
| **Malformed JSON body** | `express.json()` SyntaxError → global error handler forwards `err.status = 400` | `400 {"error": "Unexpected token ..."}` — exact parse error in dev, generic in prod | No DB writes attempted | `req.log.error` with `{err}` | All other routes unaffected | T02 |
| **Empty / missing required body** | Zod `safeParse` fails before any DB access | `400 {"error": "<Zod validation details>"}` | No DB writes | Logged at route handler | Unrelated routes unaffected | T03 |
| **Empty prompt to agent run** | Zod `z.string().min(1)` rejects before SSE headers flush | `400 JSON` — not an SSE stream | No agent status change, no DB write | Logged as 400 validation error | Streaming works for valid prompts | T21 |
| **Non-integer resource ID** | `Number("abc")` → NaN; Zod `z.number().int()` fails | `400 {"error": "..."}` | No DB access attempted | 400 in access log | All other resources unaffected | T07 |
| **Non-existent resource ID** | Drizzle SELECT returns `[]` → explicit 404 check | `404 {"error": "Agent not found"}` | No write attempted | 404 in access log | Rest of API unaffected | T08 |
| **Oversized payload (200 KB)** | Express body size limit (100 KB default) → 413, or Zod max-length rejects | `400` or `413` — never unhandled | No DB writes | Body limit error logged | All other requests unaffected | T09 |
| **SQL injection via query params** | Drizzle ORM uses parameterized queries exclusively | `200` with empty/normal results — injection string treated as literal data | DB fully protected | Nothing logged (not an error) | Full functionality | T10 |
| **Wrong HTTP method** | Express router → 404 / 405 | `404 {"error": "..."}` or 405 | No side effects | Logged | All other methods unaffected | — |

---

## 2. Auth / Session Security Layer

| Failure mode | Detection | User-visible behavior | State consistency | Observability | Degraded mode | Test |
|---|---|---|---|---|---|---|
| **No session cookie** | `requireAuth` middleware: no cookie → 401 before any route handler | `401 {"error": "Unauthorized"}` | Zero DB queries fired | 401 in access log | Login page fully functional | T04 |
| **HMAC-tampered cookie (bit-flip)** | `verifySid()` uses `crypto.timingSafeEqual`; length check + constant-time compare | `401 {"error": "Unauthorized"}` — tamper detected without DB query | No DB access | 401 in access log; timing-safe (no oracle) | Login page functional | T05 |
| **Expired session (TTL exceeded)** | `getSession()` checks `row.expire < new Date()`; deletes row, returns null | `401 {"error": "Unauthorized"}` | Expired row deleted from `sessions` table | 401 in access log | Login page functional | T06 |
| **SESSION_SECRET rotation** | All existing MACs invalid; every existing cookie fails `timingSafeEqual` | All users logged out, redirected to login — comprehensible | No DB changes needed | Burst of 401s in logs | Login/auth unaffected | — |
| **Replay of old signed cookie** | Session row absent (deleted on logout) → `getSession` returns null | `401 {"error": "Unauthorized"}` | No state leak | 401 | Login functional | — |

---

## 3. Database Layer

### 3a. Timeouts & Slow Queries

| Failure mode | Detection | User-visible behavior | State consistency | Observability | Degraded mode | Test |
|---|---|---|---|---|---|---|
| **Long-running query (> 15 s)** | PostgreSQL `statement_timeout = 15000` kills query at DB level | `503` or partial data (dashboard uses `Promise.allSettled`) | No partial writes from killed reads | `canceling statement due to statement timeout` in DB logs; `req.log.warn` | Other queries continue; dashboard shows partial data | T12 |
| **Request stall (> 25 s)** | Express request timeout middleware fires 25 s watchdog | `503 {"error": "Request timed out..."}` | No DB state change (query already cancelled by `statement_timeout`) | `req.log.warn` with method + path | SSE `/stream` routes excluded from timeout; agent streaming unaffected | T14 |
| **Connection pool exhaustion** | `pg.Pool` with `connectionTimeoutMillis: 5000` queues excess requests | Queued requests complete once a slot frees; no errors under normal burst | No state change | Pool wait visible in latency metrics | Requests queue, not dropped; 12 concurrent all served | T16 |

### 3b. Crash Recovery & Consistency

| Failure mode | Detection | User-visible behavior | State consistency | Observability | Degraded mode | Test |
|---|---|---|---|---|---|---|
| **Agent stuck in `running` after server crash** | `index.ts` boot recovery: `UPDATE agents SET status='error' WHERE status='running'` | Agent shows `error` badge; user can re-run immediately | Every orphaned agent recovers; no permanent lock | Logged at boot: `"Recovering N stuck agents"` | All other agents and features unaffected | T13 |
| **DB write fails after OpenAI succeeds** | Agent stays `running`; caught on next boot by recovery query | After restart, agent moves to `error`; output lost but run-able again | Consistent after recovery — never stuck permanently | Boot log + error badge in UI | User can re-trigger; output not persisted | T25 |
| **Concurrent same-agent run** | Route guard: `agent.status === 'running'` → 409 before OpenAI called | `409 {"error": "Agent is already running"}` | No duplicate run started | 409 in access log | Other agents run normally | T11 |

### 3c. Partial Failures

| Failure mode | Detection | User-visible behavior | State consistency | Observability | Degraded mode | Test |
|---|---|---|---|---|---|---|
| **One dashboard query fails (e.g. table locked)** | `Promise.allSettled()` isolates each of 6 queries | Dashboard renders with `0` for the failing metric; other stats show | Other metrics unaffected | `req.log.warn` for rejected promise | Dashboard loads — partial data better than blank screen | T15 |
| **DB offline / unreachable** | `pool.query('SELECT 1')` fails in `/healthz`; pool emits `error` event | `/healthz` → `503 {"status": "error", "detail": "Database unreachable"}`. App API routes return 500 or 503 | In-flight writes may not have landed | `pool.on('error')` logs; 503 on healthz; monitoring alerts on 503 | Login and static assets served; no reads/writes possible | T27 (baseline) |

---

## 4. OpenAI / AI Service Layer

### 4a. Error Classification

Every OpenAI error surfaces a structured, user-readable message. No "Internal server error" for AI failures.

| Error condition | HTTP status returned | User-visible message | Test |
|---|---|---|---|
| **429 Rate-limited** | `429` | "AI service is rate-limited. Please wait a moment and try again." | T18, T28 |
| **401 / 403 Auth / key wrong** | `503` | "AI service is not configured correctly. Check AI_INTEGRATIONS_OPENAI_API_KEY." | T18 |
| **OpenAI 5xx server error** | `503` | "AI service is temporarily unavailable. Please try again." | T18 |
| **90 s timeout (non-streaming)** | `504` | "AI service did not respond within 90 seconds. Please try again." | T18 |
| **90 s timeout (streaming SSE)** | SSE `{error: "..."}` event | "Agent run timed out after 90 seconds with no response from the AI service." | — |
| **Circuit breaker OPEN** | `503` | "AI service circuit breaker is open. Too many recent failures. Retry in Ns." | T17 |

### 4b. Exponential Backoff Retry

| Scenario | Behavior | Max overhead | Infinite storm? | Test |
|---|---|---|---|---|
| **OpenAI 429 or transient 5xx** | Retry up to 2 times; delays 1 s → 2 s (2^attempt × 1000 ms) | +3 s per request | No — hard cap MAX_RETRIES = 2 | T23 |
| **OpenAI network / DNS error** | Same retry policy (treated as transient) | +3 s | No | T23 |
| **AbortError / TimeoutError** | No retry — propagated immediately | 0 | No | T23 |
| **4xx client errors (except 429)** | No retry — permanent client failure | 0 | No | T23 |

### 4c. Circuit Breaker

| State | Condition | Behavior | Reset |
|---|---|---|---|
| **CLOSED** | < 5 consecutive failures | All calls pass through; retries allowed | — |
| **OPEN** | ≥ 5 consecutive failures | Immediate `OpenAICircuitOpenError`; no OpenAI call made; no retry | After 30 s → HALF_OPEN |
| **HALF_OPEN** | 30 s after opening | One probe call allowed through | Success → CLOSED; failure → OPEN (timer resets) |

**Maximum total OpenAI calls before circuit opens:** 5 requests × 3 attempts = 15 calls.  
**After circuit opens:** 0 OpenAI calls until 30 s elapses. No retry storms possible.

| Test scenario | Expected | Test |
|---|---|---|
| Circuit starts CLOSED on boot | Healthz 200, no circuit error | T17 |
| Circuit opens after 5 failures | Subsequent requests get 503 immediately | T24 |
| retryAfterSeconds field present | Users can show countdown | T28 |

---

## 5. SSE Streaming Layer

| Failure mode | Detection | User-visible behavior | State consistency | Observability | Degraded mode | Test |
|---|---|---|---|---|---|---|
| **Unauthenticated SSE request** | `requireAuth` fires before `res.flushHeaders()` | `401 JSON` — not an SSE stream; no stream handshake | No agent status change | 401 in access log | Auth-protected; login still works | T19 |
| **Empty/invalid prompt to stream** | Zod `z.string().min(1)` before SSE headers | `400 JSON` — client never enters SSE parse mode | No agent status change | 400 in access log | Stream works for valid prompts | T21 |
| **Client aborts mid-stream** | `req.on('close')` → `clientAbort.abort()` | User sees whatever tokens arrived; no error toast for intentional cancel | Agent reverts to `idle` (cancel path) or `error` (if OpenAI was mid-call) | `req.log.info` disconnect event | Other agents unaffected | T20 |
| **Client SSE inactivity (30 s no tokens)** | Client-side watchdog timer; aborts with descriptive toast | Toast: "No response from the AI service for 30 seconds." | Agent marked `error` server-side | Client abort error logged | User can retry | — |
| **Server-side 90 s timeout** | `AbortSignal.timeout(90_000)` → `serverTimeout.aborted = true` | SSE `{error: "...timeout..."}` event sent before `res.end()` | Agent marked `error` | `req.log.warn` with agentId | Non-streaming run also available | — |
| **Partial SSE chunk / malformed data line** | Client SSE parser skips non-`data:` lines; JSON parse failure caught and swallowed | Missing/corrupted tokens silently skipped; stream continues | No state change | Browser console warning | Stream continues with valid tokens | — |

---

## 6. Client / React Layer

| Failure mode | Detection | User-visible behavior | State consistency | Observability | Degraded mode | Test |
|---|---|---|---|---|---|---|
| **Any page-level render throw** | React `ErrorBoundary` wrapping every route | Full-page error card with "Try Again" button — never blank screen | UI state reset; server state unchanged | Browser console error | Other routes accessible via sidebar | — |
| **API fetch fails (5xx / network)** | React Query `isError` + `refetch` on every list page | Red error card with "Retry" button; no empty state confusion | Client cache invalidated | Browser console / RQ devtools | Other pages/routes unaffected | T14, T15 |
| **4xx errors (401, 404, 409)** | `isClientError()` → `retry: false` in QueryClient | Error shown immediately; no silent retry spinning | No spurious re-requests | Single failed request | Login redirect for 401 | T22 |
| **5xx errors** | `isClientError()` → `retry < 2` in QueryClient | React Query retries ×2 with built-in backoff; error shown after 3 failures | No state corruption | Retry attempts visible in network tab | UI shows loading state during retries | T22 |
| **Server error message extraction** | `extractApiError(err, fallback)` reads `response.data.error` | Toast shows real server reason ("Agent is already running") not axios boilerplate | — | — | — | — |

---

## 7. Infrastructure / Network Layer

The following failure modes cannot be safely injected in the shared Replit environment without root/network access. Behavior is documented via code path analysis.

| Failure mode | Code path | Expected behavior | Resumption |
|---|---|---|---|
| **DNS failure (OpenAI unreachable)** | `fetch()` throws `TypeError: fetch failed` (ENOTFOUND) → `isRetriable()` returns `true` → retried ×2 → `recordFailure()` ×3 → circuit trips at 5 cumulative failures | After retries: `503 {"error": "AI service is temporarily unavailable."}` | Circuit auto-resets after 30 s |
| **Packet loss / intermittent connectivity** | TCP retransmit within `AbortSignal.timeout(90_000)`; if unrecoverable → `AbortError` | `504 {"error": "AI service did not respond within 90 seconds."}` | Retry allowed; circuit counts failure |
| **Expired TLS certificate (OpenAI)** | `fetch()` throws `Error: certificate has expired` → classified as network error | After retries: `503` | Must fix certificate; circuit stays open |
| **Disk exhaustion** | `esbuild` fails at build time; at runtime `pino` buffers to memory, degrades to write errors silently; PostgreSQL WAL fails → all writes fail → 503s | Build fails fast (detectable in CI); runtime: DB errors on write paths → 503s | Free disk; restart |
| **Queue backpressure (DB pool full)** | `pg.Pool` queues connections; after `connectionTimeoutMillis: 5000` throws `Error: timeout exceeded when trying to connect` | Route handler catches → 500 or 503 | Backpressure resolves as connections free |
| **Rate limiting (infrastructure)** | Ingress/reverse proxy returns 429 or 503 before Express | Client retries 0× (429 is `isClientError` = true in RQ); user sees toast | Rate limit window expires |
| **Deadlocked transaction** | PostgreSQL detects deadlock → `ERROR: deadlock detected`; Drizzle throws; Express route handler catches | `500 {"error": "..."}` in dev; `"Internal server error"` in prod | Automatic — PostgreSQL breaks deadlock; retry safe |
| **Process crash during write** | Agent left in `running` state; boot recovery query resets all `running` → `error` | After restart: agent shows `error` badge; user can re-run | Automatic on next boot |

---

## 8. Security Boundaries

| Attack surface | Protection | Verified |
|---|---|---|
| **CORS — unknown origin** | Explicit allowlist: `*.replit.dev`, `*.replit.app`, `*.repl.co`, `localhost` (dev only) | T26 |
| **Session cookie forgery** | HMAC-SHA256 with `timingSafeEqual`; server-side session TTL | T05 |
| **SQL injection** | Drizzle ORM — all queries use parameterized bindings | T10 |
| **Information leakage in production** | Global error handler strips stack traces and internal messages in `NODE_ENV=production` | — |
| **Credentials in logs** | Pino `redact` strips `req.headers.authorization`, `req.headers.cookie`, `err.config.headers.*` | — |
| **Session fixation** | `createSession()` generates 32 random bytes (256-bit entropy) via `crypto.randomBytes` | — |

---

## 9. Test Suite Summary

| Category | Tests | PASS | WARN | FAIL | Notes |
|---|---|---|---|---|---|
| Infrastructure | 3 | 3 | 0 | 0 | Healthz (54 ms), 25 s timeout watchdog, DB-offline code path |
| HTTP / Input Validation | 5 | 5 | 0 | 0 | Malformed JSON → 400 (global handler forwards `err.status`); empty prompt → 400 |
| Auth / Session Security | 3 | 3 | 0 | 0 | No-cookie 401, HMAC bit-flip detected, TTL expiry check |
| DB / Timeout & Safety | 3 | 3 | 0 | 0 | `statement_timeout=15 s` confirmed (15 046 ms); 409 guard; SQL injection blocked |
| DB / Resilience | 4 | 4 | 0 | 0 | Boot recovery, `allSettled` partial-fail, pool pressure (12 conc.), state consistency |
| OpenAI / Resilience | 5 | 5 | 0 | 0 | Circuit breaker, live run/classification, backoff formula, no-storm, retryAfterSeconds |
| SSE / Streaming | 3 | 3 | 0 | 0 | Auth guard pre-handshake, Zod pre-handshake, curl abort → idle (953 ms) |
| Client / Retry Policy | 1 | 1 | 0 | 0 | All 4xx (incl. 429) no-retry; 5xx retry ×2 |
| Security | 1 | 1 | 0 | 0 | CORS unknown-origin blocked (2 ms) |
| **Total** | **28** | **28** | **0** | **0** | All tests PASS on every run with agent state reset at bootstrap |

---

## 10. Resilience Implementation Reference

| Component | File | What it does |
|---|---|---|
| **Circuit breaker + retry** | `artifacts/api-server/src/lib/openai-circuit.ts` | CLOSED→OPEN (5 failures), HALF_OPEN probe, 2× retry with 1s/2s backoff |
| **OpenAI error classification** | `artifacts/api-server/src/routes/agents.ts` → `classifyOpenAIError()` | Maps SDK errors to user-readable 429/503/504 |
| **DB statement timeout** | `lib/db/src/index.ts` | `options: '-c statement_timeout=15000'` on every pool connection |
| **Request timeout** | `artifacts/api-server/src/app.ts` | 25 s watchdog middleware (excludes `/stream` routes) |
| **Healthz DB probe** | `artifacts/api-server/src/routes/health.ts` | `SELECT 1` on every health check; 503 if DB unreachable |
| **Dashboard partial failure** | `artifacts/api-server/src/routes/dashboard.ts` | `Promise.allSettled()` across 6 table queries |
| **Stuck agent recovery** | `artifacts/api-server/src/index.ts` | Boot-time `UPDATE agents SET status='error' WHERE status='running'` |
| **SSE abort handling** | `artifacts/api-server/src/routes/agents.ts` | Dual `AbortController` (client + server timeout); `req.on('close')` |
| **SSE inactivity watchdog** | `artifacts/ventureforge/src/pages/agents.tsx` | 30 s client-side watchdog; aborts and shows toast |
| **Error boundaries** | `artifacts/ventureforge/src/App.tsx` | Every route wrapped; "Try Again" recovers without full reload |
| **Smart RQ retry** | `artifacts/ventureforge/src/App.tsx` | `isClientError()` skips retry on 4xx; retries 5xx ×2 |
| **API error extraction** | `artifacts/ventureforge/src/lib/api-error.ts` | `extractApiError()` unwraps `response.data.error` from axios errors |
| **Malformed JSON → 400** | `artifacts/api-server/src/app.ts` | Global handler forwards `err.status` from body-parser SyntaxError |
| **Prompt min-length** | `lib/api-spec/openapi.yaml` + codegen | `z.string().min(1)` blocks empty prompts before SSE headers flush |
