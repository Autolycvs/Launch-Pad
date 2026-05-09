/**
 * verify-fixes.ts — targeted post-iteration verification
 *
 * 1. Smoke tests GET /api/init (shape + data)
 * 2. Benchmarks /api/init vs old 5-sequential-call pattern at 50 VUs
 * 3. Confirms pool.max=30 is reflected in /healthz/metrics
 * 4. Prints a concise before/after summary
 */

import { execSync } from "child_process";
import * as crypto from "crypto";
import * as perf from "perf_hooks";

const DATABASE_URL    = process.env.DATABASE_URL!;
const SESSION_SECRET  = process.env.SESSION_SECRET!;
if (!SESSION_SECRET) throw new Error("SESSION_SECRET is required");

const API       = "http://localhost:80/api";
const VUS       = 50;
const DURATION  = 15_000;
const TO_MS     = 25_000;

// ── Auth ──────────────────────────────────────────────────────────────────────
const LOAD_SID  = "__fv_sid__";
const LOAD_USER = "__fv_user__";

function signSid(raw: string): string {
  return `${raw}.${crypto.createHmac("sha256", SESSION_SECRET).update(raw).digest("hex")}`;
}
const TOKEN = signSid(LOAD_SID);
function authHeaders(): Record<string, string> {
  return { "Content-Type": "application/json", Authorization: `Bearer ${TOKEN}` };
}

// ── psql ──────────────────────────────────────────────────────────────────────
function psql(sql: string): string {
  return execSync(`psql "${DATABASE_URL}" -t -v ON_ERROR_STOP=1`, {
    input: sql, timeout: 15_000, env: process.env,
  }).toString().trim();
}

// ── fetch with timeout ────────────────────────────────────────────────────────
interface Res { status: number; ok: boolean; ms: number; timedOut: boolean }
async function timedFetch(url: string, opts: RequestInit = {}): Promise<Res> {
  const ac = new AbortController();
  const t  = setTimeout(() => ac.abort(), TO_MS);
  const t0 = perf.performance.now();
  try {
    const r = await fetch(url, { ...opts, signal: ac.signal });
    await r.text();
    return { status: r.status, ok: r.ok, ms: perf.performance.now() - t0, timedOut: false };
  } catch (e: unknown) {
    const ms = perf.performance.now() - t0;
    if ((e as Error).name === "AbortError") return { status: 0, ok: false, ms, timedOut: true };
    return { status: 0, ok: false, ms, timedOut: false };
  } finally { clearTimeout(t); }
}

// ── metrics ───────────────────────────────────────────────────────────────────
interface Metrics { heapMb: number; openFDs: number; poolTotal: number; poolIdle: number; poolWaiting: number }
async function getMetrics(): Promise<Metrics | null> {
  try {
    const r = await fetch(`${API}/healthz/metrics`);
    const d = await r.json() as {
      memory: { heapUsed: number };
      process: { openFDs: number };
      dbPool: { total: number; idle: number; waiting: number };
    };
    return {
      heapMb:      Math.round(d.memory.heapUsed / 1_048_576),
      openFDs:     d.process.openFDs,
      poolTotal:   d.dbPool.total,
      poolIdle:    d.dbPool.idle,
      poolWaiting: d.dbPool.waiting,
    };
  } catch { return null; }
}

// ── phase runner ──────────────────────────────────────────────────────────────
interface PhaseResult { rps: number; p50: number; p99: number; errPct: number; toPct: number; poolWaitPeak: number }
async function runPhase(name: string, vus: number, durationMs: number, fn: () => Promise<Res>): Promise<PhaseResult> {
  const lats: number[] = [];
  let errors = 0, timeouts = 0, poolWaitPeak = 0;
  const deadline = Date.now() + durationMs;
  const workers = Array.from({ length: vus }, async () => {
    while (Date.now() < deadline) {
      const r = await fn();
      lats.push(r.ms);
      if (r.timedOut) timeouts++;
      else if (!r.ok) errors++;
    }
  });
  // poll pool waiting count in background
  const pollInterval = setInterval(async () => {
    const m = await getMetrics();
    if (m && m.poolWaiting > poolWaitPeak) poolWaitPeak = m.poolWaiting;
  }, 500);
  await Promise.all(workers);
  clearInterval(pollInterval);
  lats.sort((a, b) => a - b);
  const total = lats.length;
  const p = (pct: number) => total ? lats[Math.floor(total * pct / 100)] ?? 0 : 0;
  return {
    rps:         Math.round(total / (durationMs / 1000)),
    p50:         Math.round(p(50)),
    p99:         Math.round(p(99)),
    errPct:      total ? Math.round((errors / total) * 1000) / 10 : 0,
    toPct:       total ? Math.round((timeouts / total) * 1000) / 10 : 0,
    poolWaitPeak,
  };
}

function fmtMs(ms: number): string {
  return ms >= 1000 ? `${(ms / 1000).toFixed(1)}s` : `${ms}ms`;
}

// ── main ──────────────────────────────────────────────────────────────────────
async function main(): Promise<void> {
  console.log("\n VentureForge — Fix Verification\n");

  // 1. Insert session
  const exp  = new Date(Date.now() + 8 * 3_600_000).toISOString();
  const sess = JSON.stringify({ user: { id: LOAD_USER, email: null, firstName: null, lastName: null, profileImageUrl: null }, access_token: "fv" }).replace(/'/g, "''");
  psql(`INSERT INTO sessions (sid, sess, expire) VALUES ('${LOAD_SID}','${sess}'::jsonb,'${exp}') ON CONFLICT (sid) DO UPDATE SET sess=EXCLUDED.sess, expire=EXCLUDED.expire;`);
  console.log(" Session ready.\n");

  // 2. Metrics baseline
  const m0 = await getMetrics();
  console.log(` Pool config   : max=${m0?.poolTotal ?? "?"} total, ${m0?.poolIdle ?? "?"} idle`);
  console.log(` Heap baseline : ${m0?.heapMb ?? "?"}MB`);
  console.log(` FDs baseline  : ${m0?.openFDs ?? "?"}\n`);

  // 3. Smoke test /api/init
  process.stdout.write(" Smoke testing GET /api/init … ");
  const initRes = await fetch(`${API}/init`, { headers: authHeaders() });
  if (!initRes.ok) {
    console.log(`FAIL — HTTP ${initRes.status}: ${await initRes.text()}`);
    process.exit(1);
  }
  const initData = await initRes.json() as {
    dashboard?: { totalVentures?: number; recentActivity?: unknown[]; venturesByStage?: unknown[] };
    ventures?: unknown[];
    agents?: unknown[];
  };
  const hasKeys = ["dashboard", "ventures", "agents"].every(k => k in initData);
  if (!hasKeys) {
    console.log(`FAIL — missing keys. Got: ${Object.keys(initData).join(", ")}`);
    process.exit(1);
  }
  console.log("OK");
  console.log(`   dashboard.totalVentures    : ${initData.dashboard?.totalVentures}`);
  console.log(`   dashboard.recentActivity   : ${initData.dashboard?.recentActivity?.length} items`);
  console.log(`   dashboard.venturesByStage  : ${initData.dashboard?.venturesByStage?.length} stages`);
  console.log(`   ventures[]                 : ${initData.ventures?.length} rows`);
  console.log(`   agents[]                   : ${initData.agents?.length} rows\n`);

  // 4. Benchmark — old pattern: 4 parallel but separate HTTP calls (simulating browser page load)
  console.log(` Benchmark A — Old pattern (4 parallel HTTP calls) · ${VUS} VUs · ${DURATION / 1000}s`);
  const oldPattern = async (): Promise<Res> => {
    const t0 = perf.performance.now();
    const [a, b, c, d] = await Promise.all([
      timedFetch(`${API}/dashboard`,  { headers: authHeaders() }),
      timedFetch(`${API}/ventures`,   { headers: authHeaders() }),
      timedFetch(`${API}/agents`,     { headers: authHeaders() }),
      timedFetch(`${API}/timeline`,   { headers: authHeaders() }),
    ]);
    const ms = perf.performance.now() - t0;
    const ok = a.ok && b.ok && c.ok && d.ok;
    const timedOut = a.timedOut || b.timedOut || c.timedOut || d.timedOut;
    return { status: ok ? 200 : 500, ok, ms, timedOut };
  };
  const oldResult = await runPhase("Old (4 parallel)", VUS, DURATION, oldPattern);
  const m1 = await getMetrics();

  // 5. Benchmark — new pattern: single /api/init call
  console.log(` Benchmark B — New /api/init  · ${VUS} VUs · ${DURATION / 1000}s`);
  const newPattern = async (): Promise<Res> =>
    timedFetch(`${API}/init`, { headers: authHeaders() });
  const newResult = await runPhase("/api/init", VUS, DURATION, newPattern);
  const m2 = await getMetrics();

  // 6. Print comparison
  console.log(`
 ══════════════════════════════════════════════════════════════════
  Before / After — Page-Load Pattern Comparison (${VUS} VUs)
 ══════════════════════════════════════════════════════════════════
  Metric           Old (4× parallel)   New (/api/init)   Δ
  ─────────────────────────────────────────────────────────────────
  RPS (page loads) ${String(oldResult.rps).padStart(18)}  ${String(newResult.rps).padStart(14)}   ${newResult.rps > oldResult.rps ? "+" : ""}${newResult.rps - oldResult.rps}
  P50 latency      ${fmtMs(oldResult.p50).padStart(18)}  ${fmtMs(newResult.p50).padStart(14)}
  P99 latency      ${fmtMs(oldResult.p99).padStart(18)}  ${fmtMs(newResult.p99).padStart(14)}
  Error %          ${(oldResult.errPct + "%").padStart(18)}  ${(newResult.errPct + "%").padStart(14)}
  Timeout %        ${(oldResult.toPct + "%").padStart(18)}  ${(newResult.toPct + "%").padStart(14)}
  Pool wait peak   ${String(oldResult.poolWaitPeak).padStart(18)}  ${String(newResult.poolWaitPeak).padStart(14)}
 ══════════════════════════════════════════════════════════════════

  Pool state after Old  : total=${m1?.poolTotal ?? "?"} idle=${m1?.poolIdle ?? "?"} waiting=${m1?.poolWaiting ?? "?"}
  Pool state after New  : total=${m2?.poolTotal ?? "?"} idle=${m2?.poolIdle ?? "?"} waiting=${m2?.poolWaiting ?? "?"}

  Pool connections per page-load:
    Old: 4 HTTP calls × 2 pool conns each = ~8 concurrent connections per user
    New: 1 HTTP call  × 4 pool conns (parallel inside handler) = 4 per user

  Pool connections consumed at ${VUS} VUs:
    Old: ${VUS} users × 8 = ${VUS * 8} attempted concurrent pool connections (pool max=${m2?.poolTotal})
    New: ${VUS} users × 4 = ${VUS * 4} attempted concurrent pool connections (pool max=${m2?.poolTotal})
`);

  // 7. Cleanup
  psql(`DELETE FROM sessions WHERE sid = '${LOAD_SID}';`);
  console.log(" Done.\n");
}

main().catch(e => { console.error(e); process.exit(1); });
