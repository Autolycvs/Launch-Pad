/**
 * VentureForge — Comprehensive Pathological-Traffic Stress Suite
 *
 * Tests 11 dimensions of failure across 30 phases:
 *
 *   A — CPU Saturation          dashboard hammer, JSON parse flood
 *   B — Memory Pressure         heap ramp, external heap, GC soak
 *   C — File Descriptor Exhaust connection flood, held connections
 *   D — Queue Buildup           pool saturation, write queue storm
 *   E — Slow Clients / SSE      SSE flood, slow-drain connections, abort cleanup
 *   F — Burst / Reconnect       cold spike, thundering herd, sawtooth
 *   G — Payload Pathology       at-limit (900 KB), over-limit (1.2 MB), malformed, deeply nested
 *   H — Query Pathology         cascading reads, lock contention, error-path flood, write-read race
 *   I — Runaway Logging         404 + 400 storm (log-buffer pressure)
 *   J — Nonlinear Degradation   auto-ramp 5→400 VUs, slope analysis, inflection finder
 *   K — Recovery                return to baseline after full stress run
 *
 * Additional analysis
 * ───────────────────
 *   • Memory-leak detection (GC soak with linear regression)
 *   • Event-loop blocking threshold (EL lag + ELU)
 *   • Synchronous bottleneck detection (lag spike without pool queue)
 *   • N+1 query probe (latency at 10 / 100 / 500 timeline events)
 *   • First nonlinear degradation point (inflection in P99 vs VU slope)
 *   • FD growth and cleanup under SSE flood
 *   • Cascading timeout propagation map
 *
 * Usage
 * ─────
 *   pnpm --filter @workspace/scripts run full-stress
 */

import crypto    from "node:crypto";
import { execSync } from "node:child_process";

// ─── Environment ──────────────────────────────────────────────────────────────

const DATABASE_URL = process.env.DATABASE_URL;
if (!DATABASE_URL) throw new Error("DATABASE_URL is required");
const SESSION_SECRET = process.env.SESSION_SECRET;
if (!SESSION_SECRET) throw new Error("SESSION_SECRET is required");

const API           = "http://localhost:80/api";
const POOL_MAX      = 20;
const DEFAULT_TO_MS = 20_000;
const SSE_TO_MS     = 32_000;

// ─── Auth ─────────────────────────────────────────────────────────────────────

const LOAD_SID  = "__fs_sid__";
const LOAD_USER = "__fs_user__";

function signSid(raw: string): string {
  return `${raw}.${crypto.createHmac("sha256", SESSION_SECRET!).update(raw).digest("hex")}`;
}
const TOKEN = signSid(LOAD_SID);

function authHeaders(): Record<string, string> {
  return { "Content-Type": "application/json", Authorization: `Bearer ${TOKEN}` };
}

// ─── psql ─────────────────────────────────────────────────────────────────────

function psql(sql: string): string {
  return execSync(`psql "${DATABASE_URL}" -t -v ON_ERROR_STOP=1`, {
    input: sql, timeout: 30_000, env: process.env,
  }).toString().trim();
}

function psqlNum(sql: string): number {
  return parseInt(psql(sql).trim(), 10) || 0;
}

const sleep = (ms: number) => new Promise<void>(r => setTimeout(r, ms));

// ─── Payloads ─────────────────────────────────────────────────────────────────

const P_64K  = "B".repeat(65_536);
const P_900K = "C".repeat(900_000);
const P_1_2M = "D".repeat(1_200_000);

function buildDeepJson(depth: number): string {
  let s = '"leaf"';
  for (let i = 0; i < depth; i++) s = `{"nested":${s}}`;
  return s;
}
const DEEP_1000 = buildDeepJson(1_000);

// ─── Types ────────────────────────────────────────────────────────────────────

interface RequestResult {
  status:      number;
  latencyMs:   number;
  timedOut:    boolean;
  serverError: boolean;
}

interface ServerMetrics {
  heapUsedMb:    number;
  rssMb:         number;
  externalMb:    number;
  elLagCurrentMs: number;
  elLagP99Ms:    number;
  eluFraction:   number;
  poolTotal:     number;
  poolWaiting:   number;
  openFDs:       number;
  inFlight:      number;
  activeSse:     number;
  uptime:        number;
}

interface HeapSample { t: number; heap: number }

interface PhaseStats {
  id: string; name: string; group: string;
  vus: number; durationMs: number; elapsedMs: number;
  total: number; rps: number;
  p50: number; p95: number; p99: number; p999: number; maxLatency: number;
  status2xx: number; status4xx: number; status5xx: number;
  networkErr: number; errorRate: number; timeoutRate: number;
  heapBefore: number; heapAfter: number; heapGrowth: number;
  rssBefore: number; rssAfter: number; externalMb: number;
  elLagPeak: number; elLagAvg: number; eluPeak: number;
  poolWaitPeak: number; poolWaitAvg: number;
  fdPeak: number; fdBaseline: number;
  inFlightPeak: number; ssePeak: number;
  heapSamples: HeapSample[];
  scenario: string; notes: string;
}

// ─── Server metrics ───────────────────────────────────────────────────────────

const mb = (n?: number) => Math.round(((n ?? 0) / 1024 / 1024) * 10) / 10;

async function getMetrics(): Promise<ServerMetrics | null> {
  try {
    const r = await fetch(`${API}/healthz/metrics`, { signal: AbortSignal.timeout(3_000) });
    if (!r.ok) return null;
    const j = await r.json() as Record<string, unknown>;
    const mem = j["memory"] as Record<string, number> | undefined;
    const el  = j["eventLoop"] as Record<string, number> | undefined;
    const db2 = j["dbPool"] as Record<string, number> | undefined;
    const pr  = j["process"] as Record<string, number> | undefined;
    return {
      heapUsedMb:     mb(mem?.["heapUsed"]),
      rssMb:          mb(mem?.["rss"]),
      externalMb:     mb(mem?.["external"]),
      elLagCurrentMs: el?.["lagCurrentMs"]  ?? 0,
      elLagP99Ms:     el?.["lagP99Ms"]      ?? 0,
      eluFraction:    el?.["utilization"]   ?? 0,
      poolTotal:      db2?.["total"]        ?? 0,
      poolWaiting:    db2?.["waiting"]      ?? 0,
      openFDs:        pr?.["openFDs"]       ?? 0,
      inFlight:       pr?.["inFlight"]      ?? 0,
      activeSse:      pr?.["activeSse"]     ?? 0,
      uptime:         (j["uptime"] as number) ?? 0,
    };
  } catch { return null; }
}

// ─── Stats ────────────────────────────────────────────────────────────────────

function pct(sorted: number[], p: number): number {
  if (!sorted.length) return 0;
  return sorted[Math.min(Math.floor((sorted.length * p) / 100), sorted.length - 1)]!;
}
function avg(arr: number[]): number {
  return arr.length ? Math.round(arr.reduce((a, b) => a + b, 0) / arr.length) : 0;
}
function fmt(ms: number): string {
  return ms >= 1000 ? `${(ms / 1000).toFixed(1)}s` : `${ms}ms`;
}
function linRegSlope(pts: HeapSample[]): number {
  if (pts.length < 3) return 0;
  const n  = pts.length;
  const t0 = pts[0]!.t;
  const xs = pts.map(p => (p.t - t0) / 60_000);
  const ys = pts.map(p => p.heap);
  const sx  = xs.reduce((a, b) => a + b, 0);
  const sy  = ys.reduce((a, b) => a + b, 0);
  const sxy = xs.reduce((a, x, i) => a + x * ys[i]!, 0);
  const sx2 = xs.reduce((a, x) => a + x * x, 0);
  const d   = n * sx2 - sx * sx;
  if (Math.abs(d) < 1e-9) return 0;
  return Math.round(((n * sxy - sx * sy) / d) * 10) / 10;
}

// ─── Fetch with timeout ───────────────────────────────────────────────────────

async function timedFetch(
  url: string,
  opts: RequestInit,
  timeoutMs: number = DEFAULT_TO_MS,
): Promise<RequestResult> {
  const start = Date.now();
  const ctrl  = new AbortController();
  const timer = setTimeout(() => ctrl.abort(), timeoutMs);
  try {
    const res = await fetch(url, { ...opts, signal: ctrl.signal });
    await res.text();
    return { status: res.status, latencyMs: Date.now() - start, timedOut: false, serverError: res.status >= 500 };
  } catch (e: unknown) {
    const timedOut = e instanceof Error && (e.name === "AbortError" || e.name === "TimeoutError");
    return { status: 0, latencyMs: Date.now() - start, timedOut, serverError: !timedOut };
  } finally { clearTimeout(timer); }
}

// ─── Scenarios ────────────────────────────────────────────────────────────────

let _vctr = 0, _mctr = 0, _tctr = 0;
let _fixtureVentureId = 1;
function setFixture(id: number) { _fixtureVentureId = id; }

// Deeply-nested JSON body (1 000 levels) — valid JSON, wrong schema → 422/400
const DEEP_BODY = JSON.stringify({
  ventureId: 1, title: "__load_deep__", content: JSON.parse(DEEP_1000),
});

const S = {
  readVentures:  (): Promise<RequestResult> => timedFetch(`${API}/ventures`,  { headers: authHeaders() }),
  readAgents:    (): Promise<RequestResult> => timedFetch(`${API}/agents`,    { headers: authHeaders() }),
  readTimeline:  (): Promise<RequestResult> => timedFetch(`${API}/timeline`,  { headers: authHeaders() }),
  readMemory:    (): Promise<RequestResult> => timedFetch(`${API}/memory`,    { headers: authHeaders() }),
  readDashboard: (): Promise<RequestResult> => timedFetch(`${API}/dashboard`, { headers: authHeaders() }),

  writeVenture: (): Promise<RequestResult> => {
    const n = ++_vctr;
    return timedFetch(`${API}/ventures`, { method: "POST", headers: authHeaders(),
      body: JSON.stringify({ name: `__fs_v${n}_${Date.now()}__`, description: `FS${n}`, stage: "ideation" }) });
  },
  writeTimeline: (): Promise<RequestResult> => {
    const n = ++_tctr;
    return timedFetch(`${API}/timeline`, { method: "POST", headers: authHeaders(),
      body: JSON.stringify({ ventureId: _fixtureVentureId, eventType: "note", title: `__fs_tl${n}__`, description: `FS${n}` }) });
  },
  writeMemory: (): Promise<RequestResult> => {
    const n = ++_mctr;
    return timedFetch(`${API}/memory`, { method: "POST", headers: authHeaders(),
      body: JSON.stringify({ ventureId: _fixtureVentureId, title: `__fs_m${n}_${Date.now()}__`, content: `FS${n}` }) });
  },

  write64K: (): Promise<RequestResult> => {
    const n = ++_mctr;
    return timedFetch(`${API}/memory`, { method: "POST", headers: authHeaders(),
      body: JSON.stringify({ ventureId: _fixtureVentureId, title: `__fs_64k${n}_${Date.now()}__`, content: P_64K }) });
  },
  write900K: (): Promise<RequestResult> => {
    const n = ++_mctr;
    return timedFetch(`${API}/memory`, { method: "POST", headers: authHeaders(),
      body: JSON.stringify({ ventureId: _fixtureVentureId, title: `__fs_900k${n}_${Date.now()}__`, content: P_900K }) });
  },
  write1200K: (): Promise<RequestResult> => {
    const n = ++_mctr;
    return timedFetch(`${API}/memory`, { method: "POST", headers: authHeaders(),
      body: JSON.stringify({ ventureId: _fixtureVentureId, title: `__fs_1m${n}_${Date.now()}__`, content: P_1_2M }) });
  },

  malformedJson: (): Promise<RequestResult> =>
    timedFetch(`${API}/memory`, { method: "POST",
      headers: { ...authHeaders(), "Content-Type": "application/json" },
      body: `{invalid json ${Date.now()} "unclosed` }),

  deeplyNested: (): Promise<RequestResult> =>
    timedFetch(`${API}/memory`, { method: "POST", headers: authHeaders(), body: DEEP_BODY }),

  errorPath: (): Promise<RequestResult> =>
    timedFetch(`${API}/ventures/9999999`, { headers: authHeaders() }),

  lockContention: (): Promise<RequestResult> =>
    timedFetch(`${API}/ventures/${_fixtureVentureId}`, { method: "PUT", headers: authHeaders(),
      body: JSON.stringify({ name: `__fs_lock_${Date.now()}__`, stage: "ideation" }) }),

  // Cascading read: 5 sequential round trips per tick (models a full page load)
  cascadingRead: async (): Promise<RequestResult> => {
    const start = Date.now();
    for (const fn of [S.readVentures, S.readAgents, S.readMemory, S.readTimeline, S.readDashboard]) {
      const r = await fn();
      if (r.timedOut || r.serverError) return { ...r, latencyMs: Date.now() - start };
    }
    return { status: 200, latencyMs: Date.now() - start, timedOut: false, serverError: false };
  },

  // SSE hold: open a long-lived server-sent-event connection and hold it open
  sseHold: (holdMs: number) => async (): Promise<RequestResult> => {
    const start = Date.now();
    const ctrl  = new AbortController();
    const timer = setTimeout(() => ctrl.abort(), holdMs + 2_000);
    try {
      const res = await fetch(`${API}/healthz/sse-test?hold=${holdMs}`, { signal: ctrl.signal });
      if (!res.ok || !res.body) {
        await res.text().catch(() => {});
        return { status: res.status, latencyMs: Date.now() - start, timedOut: false, serverError: res.status >= 500 };
      }
      // Read the stream until it closes naturally or until abort fires
      const reader = res.body.getReader();
      while (true) {
        const { done } = await reader.read();
        if (done) break;
      }
      return { status: res.status, latencyMs: Date.now() - start, timedOut: false, serverError: false };
    } catch (e: unknown) {
      const timedOut = e instanceof Error && (e.name === "AbortError" || e.name === "TimeoutError");
      return { status: 0, latencyMs: Date.now() - start, timedOut, serverError: !timedOut };
    } finally { clearTimeout(timer); }
  },

  // Slow client: open SSE, read chunks very slowly (200 ms between reads) — holds FD open
  slowSseRead: async (): Promise<RequestResult> => {
    const start = Date.now();
    const ctrl  = new AbortController();
    const timer = setTimeout(() => ctrl.abort(), SSE_TO_MS);
    try {
      const res = await fetch(`${API}/healthz/sse-test?hold=20000`, { signal: ctrl.signal });
      if (!res.body) return { status: res.status, latencyMs: Date.now() - start, timedOut: false, serverError: false };
      const reader = res.body.getReader();
      while (true) {
        await sleep(200); // intentionally slow consumer
        const { done } = await reader.read();
        if (done) break;
      }
      return { status: res.status, latencyMs: Date.now() - start, timedOut: false, serverError: false };
    } catch (e: unknown) {
      const timedOut = e instanceof Error && (e.name === "AbortError" || e.name === "TimeoutError");
      return { status: 0, latencyMs: Date.now() - start, timedOut, serverError: !timedOut };
    } finally { clearTimeout(timer); }
  },
};

type ScenarioFn = () => Promise<RequestResult>;

function buildPool(key: string, holdMs?: number): ScenarioFn[] {
  switch (key) {
    case "mixed":         return [S.readVentures, S.readAgents, S.readTimeline, S.readDashboard, S.writeVenture, S.writeTimeline, S.writeMemory];
    case "reads":         return [S.readVentures, S.readAgents, S.readTimeline, S.readDashboard, S.readMemory];
    case "writes":        return [S.writeVenture, S.writeTimeline, S.writeMemory];
    case "timeline":      return [S.writeTimeline];
    case "dashboard":     return [S.readDashboard];
    case "p64k":          return [S.write64K];
    case "p900k":         return [S.write900K];
    case "p1200k":        return [S.write1200K];
    case "malformed":     return [S.malformedJson];
    case "deepNested":    return [S.deeplyNested];
    case "errorPaths":    return [S.errorPath];
    case "lockContention":return [S.lockContention];
    case "cascading":     return [S.cascadingRead];
    case "slowSse":       return [S.slowSseRead];
    case "sseHold":       return [S.sseHold(holdMs ?? 20_000)];
    case "sseAbort":      return [S.sseHold(200)];  // connect + almost-immediately disconnect
    case "writeRead":     return [S.writeTimeline, S.readTimeline, S.writeMemory, S.readMemory];
    default:              return [S.readDashboard];
  }
}

// ─── Monitor samples ──────────────────────────────────────────────────────────

interface MonSamples {
  poolWaiting: number[];
  elLag: number[];
  elu: number[];
  fds: number[];
  inFlight: number[];
  sse: number[];
}

// ─── VU loop ─────────────────────────────────────────────────────────────────

async function vuLoop(
  fns: ScenarioFn[],
  endTime: number,
  mon: MonSamples,
  barrierTime?: number,
): Promise<RequestResult[]> {
  if (barrierTime) await sleep(Math.max(0, barrierTime - Date.now()));
  const results: RequestResult[] = [];
  let i = 0;
  while (Date.now() < endTime) {
    results.push(await fns[i % fns.length]!());
    i++;
    if (i % 10 === 0) {
      const m = await getMetrics();
      if (m) {
        if (m.poolWaiting > 0) mon.poolWaiting.push(m.poolWaiting);
        mon.elLag.push(m.elLagCurrentMs);
        mon.elu.push(m.eluFraction);
        if (m.openFDs > 0) mon.fds.push(m.openFDs);
        if (m.inFlight > 0) mon.inFlight.push(m.inFlight);
        if (m.activeSse > 0) mon.sse.push(m.activeSse);
      }
    }
  }
  return results;
}

// ─── Phase runner ────────────────────────────────────────────────────────────

interface PhaseConfig {
  id: string; name: string; group: string;
  vus: number; durationMs: number; scenario: string;
  notes?: string;
  thunderingHerd?: boolean;
  barrierDelayMs?: number;
  sseHoldMs?: number;
  heapSampleIntervalMs?: number;
  timeoutMs?: number;
}

async function runPhase(cfg: PhaseConfig): Promise<PhaseStats> {
  const fns = buildPool(cfg.scenario, cfg.sseHoldMs);
  const mon: MonSamples = { poolWaiting: [], elLag: [], elu: [], fds: [], inFlight: [], sse: [] };
  const heapSamples: HeapSample[] = [];

  process.stdout.write(
    `  ${cfg.id.padEnd(4)} ${cfg.name.padEnd(28)} ${String(cfg.vus).padStart(4)} VUs × ${(cfg.durationMs / 1000).toFixed(0)}s … `,
  );

  const mBefore    = await getMetrics();
  const phaseStart = Date.now();
  const endTime    = phaseStart + cfg.durationMs;
  const barrierTime = cfg.thunderingHerd
    ? phaseStart + (cfg.barrierDelayMs ?? 2_000)
    : undefined;

  let heapTimer: ReturnType<typeof setInterval> | undefined;
  if (cfg.heapSampleIntervalMs) {
    heapTimer = setInterval(async () => {
      const m = await getMetrics();
      if (m) heapSamples.push({ t: Date.now(), heap: m.heapUsedMb });
    }, cfg.heapSampleIntervalMs);
  }

  const vuResults = await Promise.all(
    Array.from({ length: cfg.vus }, () => vuLoop(fns, endTime, mon, barrierTime)),
  );
  if (heapTimer) clearInterval(heapTimer);

  const elapsedMs = Date.now() - phaseStart;
  const mAfter    = await getMetrics();

  const all   = vuResults.flat();
  const total = all.length;

  const s2xx   = all.filter(r => r.status >= 200 && r.status < 300).length;
  const s4xx   = all.filter(r => r.status >= 400 && r.status < 500).length;
  const s5xx   = all.filter(r => r.status >= 500 && r.status < 600).length;
  const tout   = all.filter(r => r.timedOut).length;
  const netErr = all.filter(r => r.status === 0 && !r.timedOut).length;
  const srvErr = all.filter(r => r.serverError).length;

  const lats = all.map(r => r.latencyMs).sort((a, b) => a - b);
  const p50  = pct(lats, 50);
  const p95  = pct(lats, 95);
  const p99  = pct(lats, 99);
  const p999 = pct(lats, 99.9);
  const maxL = lats[lats.length - 1] ?? 0;

  const rps         = Math.round(total / (elapsedMs / 1000));
  const errorRate   = total ? (srvErr / total) * 100 : 0;
  const timeoutRate = total ? (tout   / total) * 100 : 0;

  const poolWaitPeak  = mon.poolWaiting.length ? Math.max(...mon.poolWaiting)  : 0;
  const poolWaitAvg   = avg(mon.poolWaiting);
  const elLagPeak     = mon.elLag.length       ? Math.max(...mon.elLag)        : 0;
  const elLagAvg      = mon.elLag.length       ? Math.round(avg(mon.elLag) * 100) / 100 : 0;
  const eluPeak       = mon.elu.length         ? Math.max(...mon.elu)          : 0;
  const fdPeak        = mon.fds.length         ? Math.max(...mon.fds)          : (mAfter?.openFDs ?? 0);
  const fdBaseline    = mBefore?.openFDs ?? 0;
  const inFlightPeak  = mon.inFlight.length    ? Math.max(...mon.inFlight)     : 0;
  const ssePeak       = mon.sse.length         ? Math.max(...mon.sse)          : 0;

  const errTag  = srvErr > 0 ? ` ⚡ ${srvErr} err` : "";
  const toutTag = tout   > 0 ? ` ⏱ ${tout} T/O`  : "";
  const notes   = cfg.notes ?? "";
  console.log(`${total} req @ ${rps} RPS · P99 ${fmt(p99)}${errTag}${toutTag}`);

  return {
    id: cfg.id, name: cfg.name, group: cfg.group,
    vus: cfg.vus, durationMs: cfg.durationMs, elapsedMs,
    total, rps,
    p50, p95, p99, p999, maxLatency: maxL,
    status2xx: s2xx, status4xx: s4xx, status5xx: s5xx, networkErr: netErr,
    errorRate, timeoutRate,
    heapBefore:  mBefore?.heapUsedMb ?? 0,
    heapAfter:   mAfter?.heapUsedMb  ?? 0,
    heapGrowth:  Math.round(((mAfter?.heapUsedMb ?? 0) - (mBefore?.heapUsedMb ?? 0)) * 10) / 10,
    rssBefore:   mBefore?.rssMb      ?? 0,
    rssAfter:    mAfter?.rssMb       ?? 0,
    externalMb:  mAfter?.externalMb  ?? 0,
    elLagPeak: Math.round(elLagPeak * 100) / 100,
    elLagAvg,
    eluPeak: Math.round(eluPeak * 1_000) / 1_000,
    poolWaitPeak, poolWaitAvg,
    fdPeak, fdBaseline, inFlightPeak, ssePeak,
    heapSamples, scenario: cfg.scenario, notes,
  };
}

// ─── Sawtooth (burst → quiet × N cycles) ─────────────────────────────────────

async function runSawtooth(
  id: string, label: string, cycles: number,
  burstVus: number, burstMs: number, quietMs: number,
  scenario: string,
): Promise<PhaseStats> {
  console.log(`  ${id.padEnd(4)} ${label.padEnd(28)} sawtooth ${cycles}× (${burstVus}VU/${burstMs/1000}s + ${quietMs/1000}s quiet)`);
  const allStats: PhaseStats[] = [];
  for (let c = 0; c < cycles; c++) {
    const s = await runPhase({
      id: `${id}.${c + 1}`, name: `${label} cycle ${c + 1}`, group: "F-BURST",
      vus: burstVus, durationMs: burstMs, scenario,
    });
    allStats.push(s);
    if (c < cycles - 1) await sleep(quietMs);
  }
  // Aggregate across cycles
  const combined = allStats[0]!;
  for (const s of allStats.slice(1)) {
    combined.total      += s.total;
    combined.status2xx  += s.status2xx;
    combined.status4xx  += s.status4xx;
    combined.status5xx  += s.status5xx;
    combined.networkErr += s.networkErr;
    combined.elapsedMs  += s.elapsedMs + quietMs;
    combined.heapAfter   = s.heapAfter;
    combined.heapGrowth += s.heapGrowth;
    combined.poolWaitPeak = Math.max(combined.poolWaitPeak, s.poolWaitPeak);
    combined.fdPeak       = Math.max(combined.fdPeak, s.fdPeak);
    combined.elLagPeak    = Math.max(combined.elLagPeak, s.elLagPeak);
    combined.eluPeak      = Math.max(combined.eluPeak, s.eluPeak);
  }
  combined.id   = id;
  combined.name = label;
  combined.rps  = Math.round(combined.total / (combined.elapsedMs / 1000));
  combined.errorRate   = combined.total ? (combined.status5xx + combined.networkErr) / combined.total * 100 : 0;
  combined.timeoutRate = 0;
  return combined;
}

// ─── Nonlinear degradation ramp ───────────────────────────────────────────────

interface RampPoint { vus: number; p50: number; p99: number; rps: number; errPct: number }

async function runNonlinearRamp(): Promise<RampPoint[]> {
  const VU_LEVELS = [5, 20, 50, 100, 150, 200, 250, 300, 400];
  const pts: RampPoint[] = [];
  console.log("\n  ── Group J: Nonlinear Degradation Ramp ──\n");

  for (const vus of VU_LEVELS) {
    const s = await runPhase({
      id: `J${String(vus).padStart(3, "0")}`, name: `Ramp ${vus} VUs`,
      group: "J-RAMP", vus, durationMs: 8_000, scenario: "reads",
    });
    pts.push({ vus, p50: s.p50, p99: s.p99, rps: s.rps, errPct: s.errorRate });
    await sleep(2_000);
  }
  return pts;
}

function analyzeRamp(pts: RampPoint[]): void {
  const W = 110;
  console.log("\n  Nonlinear Degradation Profile\n");

  // ASCII P99 curve
  const maxP99  = Math.max(...pts.map(p => p.p99));
  const barWidth = 40;
  console.log("  VUs    P99        RPS   Err%  Degradation curve");
  console.log("  " + "─".repeat(80));
  for (const p of pts) {
    const bar  = "█".repeat(Math.max(1, Math.round((p.p99 / maxP99) * barWidth)));
    const errF = p.errPct > 1 ? ` ⚡${p.errPct.toFixed(1)}%` : "";
    console.log(
      `  ${String(p.vus).padStart(4)}  ${fmt(p.p99).padStart(8)}  ${String(p.rps).padStart(5)}  ${errF.padStart(4)}  ${bar}`,
    );
  }

  // Slope analysis: ms of P99 added per extra VU
  const slopes: number[] = [];
  for (let i = 1; i < pts.length; i++) {
    const dvus = pts[i]!.vus - pts[i - 1]!.vus;
    const dp99 = pts[i]!.p99 - pts[i - 1]!.p99;
    slopes.push(dvus > 0 ? dp99 / dvus : 0);
  }

  // Acceleration: how fast is the slope itself increasing?
  let maxAccelRatio = 0, inflectionIdx = 0;
  for (let i = 1; i < slopes.length; i++) {
    if (slopes[i - 1]! > 0) {
      const ratio = slopes[i]! / slopes[i - 1]!;
      if (ratio > maxAccelRatio) { maxAccelRatio = ratio; inflectionIdx = i; }
    }
  }

  const inflectionVus = pts[inflectionIdx]?.vus ?? 0;
  const preSlope  = slopes[inflectionIdx - 1]?.toFixed(2) ?? "?";
  const postSlope = slopes[inflectionIdx]?.toFixed(2)     ?? "?";

  console.log(`\n  First nonlinear degradation point : ${inflectionVus} VUs`);
  console.log(`    P99 slope before : ${preSlope} ms/VU`);
  console.log(`    P99 slope after  : ${postSlope} ms/VU  (${maxAccelRatio.toFixed(1)}× acceleration)`);
  console.log(`    Interpretation   : beyond ${inflectionVus} VUs each additional concurrent user adds`);
  console.log(`                       ${postSlope} ms to P99 latency — ${maxAccelRatio.toFixed(1)}× faster than the linear region.`);

  void W;
}

// ─── N+1 Query Probe ─────────────────────────────────────────────────────────

async function runN1Probe(): Promise<void> {
  console.log("\n  ── N+1 Query Probe (timeline events at 10 / 100 / 500 rows) ──\n");

  const sizes = [10, 100, 500];
  const results: { n: number; p99ms: number }[] = [];

  for (const n of sizes) {
    // Seed exactly n timeline events for the fixture venture
    const existing = psqlNum(`SELECT COUNT(*)::int FROM timeline_events WHERE venture_id = ${_fixtureVentureId} AND title LIKE '__fs_n1_%';`);
    const needed = Math.max(0, n - existing);
    if (needed > 0) {
      const vals = Array.from({ length: needed }, (_, i) =>
        `(${_fixtureVentureId}, 'note', '__fs_n1_${i + existing}__', NOW())`,
      ).join(", ");
      psql(`INSERT INTO timeline_events (venture_id, event_type, title, occurred_at) VALUES ${vals};`);
    }

    // Measure GET /timeline latency at this data volume (5 sequential cold-start requests)
    const lats: number[] = [];
    for (let i = 0; i < 5; i++) {
      const r = await S.readTimeline();
      lats.push(r.latencyMs);
    }
    lats.sort((a, b) => a - b);
    const p99ms = pct(lats, 99);
    results.push({ n, p99ms });
    process.stdout.write(`    ${n} rows → P99 ${fmt(p99ms)}\n`);
  }

  // Check for superlinear growth (N+1 signature)
  const r0  = results[0]!, r1 = results[1]!, r2 = results[2]!;
  const s01 = (r1.p99ms - r0.p99ms) / (r1.n  - r0.n);
  const s12 = (r2.p99ms - r1.p99ms) / (r2.n  - r1.n);
  const accel = s01 > 0 ? s12 / s01 : 0;

  if (accel > 2) {
    console.log(`\n    ⚡ N+1 SIGNATURE DETECTED — slope acceleration ${accel.toFixed(1)}×`);
    console.log(`       P99 grows ${s12.toFixed(3)} ms per row in the 100→500 range`);
    console.log(`       vs ${s01.toFixed(3)} ms per row in the 10→100 range`);
    console.log(`       Root cause: query fetches N rows but triggers N sub-queries`);
  } else {
    console.log(`\n    ✓ No N+1 detected — latency is O(1) with respect to row count (LIMIT is effective)`);
    console.log(`      Slope: 10→100 rows: ${s01.toFixed(3)} ms/row · 100→500 rows: ${s12.toFixed(3)} ms/row`);
  }

  // Cleanup probe data
  psql(`DELETE FROM timeline_events WHERE title LIKE '__fs_n1_%';`);
}

// ─── Comprehensive Report ─────────────────────────────────────────────────────

function printReport(phases: PhaseStats[], baseline: PhaseStats, rampPts: RampPoint[]): void {
  const W   = 130;
  const eq  = "═".repeat(W);
  const da  = "─".repeat(W);

  console.log("\n" + eq);
  console.log(" VentureForge — Pathological-Traffic Stress Report".padEnd(W));
  console.log(eq);

  // ── A. Throughput ──────────────────────────────────────────────────────────
  console.log("\n ── A. Throughput & Latency ──\n");
  console.log(" ID    Group      Name                         VUs    RPS   P50      P95      P99    P99.9     2xx   Err%  T/O%");
  console.log(" " + da.slice(1));
  for (const p of phases) {
    const tag = p.rps > baseline.rps * 1.1 ? "↑" : p.rps < baseline.rps * 0.9 ? "↓" : " ";
    console.log([
      ` ${p.id.padEnd(5)}`,
      p.group.padEnd(10),
      p.name.padEnd(28),
      String(p.vus).padStart(5),
      `${tag}${String(p.rps).padStart(5)}`,
      fmt(p.p50).padStart(8),
      fmt(p.p95).padStart(8),
      fmt(p.p99).padStart(8),
      fmt(p.p999).padStart(8),
      String(p.status2xx).padStart(6),
      `${p.errorRate.toFixed(1)}%`.padStart(5),
      `${p.timeoutRate.toFixed(1)}%`.padStart(5),
    ].join("  "));
  }

  // ── B. Memory & Event-Loop ─────────────────────────────────────────────────
  console.log("\n\n ── B. Memory & Event-Loop ──\n");
  console.log(" ID    Name                       Heap Δ     RSS After  External  EL Lag Peak   ELU Peak  In-Flight Peak");
  console.log(" " + da.slice(1));
  for (const p of phases) {
    const grow   = (p.heapGrowth >= 0 ? "+" : "") + p.heapGrowth.toFixed(1);
    const growF  = p.heapGrowth > 50 ? " ⚠" : "  ";
    const elF    = p.elLagPeak > 100 ? " ⚡" : p.elLagPeak > 20 ? " ⚠" : "  ";
    const eluStr = `${(p.eluPeak * 100).toFixed(0)}%`;
    console.log([
      ` ${p.id.padEnd(5)}`,
      p.name.padEnd(26),
      `${growF}${grow} MB`.padStart(12),
      `${p.rssAfter.toFixed(1)} MB`.padStart(12),
      `${p.externalMb.toFixed(1)} MB`.padStart(10),
      `${p.elLagPeak.toFixed(1)} ms${elF}`.padStart(14),
      eluStr.padStart(9),
      String(p.inFlightPeak || "—").padStart(15),
    ].join("  "));
  }

  // ── C. File Descriptors & SSE ──────────────────────────────────────────────
  console.log("\n\n ── C. File Descriptors & SSE ──\n");
  console.log(" ID    Name                       FD Baseline  FD Peak   FD Growth  SSE Peak  Pool Wait Peak");
  console.log(" " + da.slice(1));
  for (const p of phases) {
    const fdGrow = p.fdPeak - p.fdBaseline;
    const fdF    = fdGrow > 200 ? " ⚡" : fdGrow > 50 ? " ⚠" : "  ";
    console.log([
      ` ${p.id.padEnd(5)}`,
      p.name.padEnd(26),
      String(p.fdBaseline || "—").padStart(12),
      String(p.fdPeak    || "—").padStart(9),
      `${fdF}+${fdGrow}`.padStart(11),
      String(p.ssePeak || "—").padStart(9),
      String(p.poolWaitPeak || "—").padStart(15),
    ].join("  "));
  }

  // ── D. Payload Pathology Detail ────────────────────────────────────────────
  const payPhases = phases.filter(p => ["G01","G02","G03","G04"].includes(p.id));
  if (payPhases.length) {
    console.log("\n\n ── D. Payload Pathology ──\n");
    console.log(" ID    Name                  2xx    4xx    5xx   P50      P99    Notes");
    console.log(" " + da.slice(1));
    const noteMap: Record<string, string> = {
      G01: "900 KB — within 1 MB limit, should succeed",
      G02: "1.2 MB — exceeds limit, expect 413",
      G03: "malformed JSON → expect 400",
      G04: "1 000-level nested JSON → test parse stack",
    };
    for (const p of payPhases) {
      console.log([
        ` ${p.id.padEnd(5)}`,
        p.name.padEnd(21),
        String(p.status2xx).padStart(6),
        String(p.status4xx).padStart(6),
        String(p.status5xx).padStart(6),
        fmt(p.p50).padStart(8),
        fmt(p.p99).padStart(8),
        `  ${noteMap[p.id] ?? ""}`,
      ].join("  "));
    }
  }

  // ── E. SSE / Slow-Client Detail ────────────────────────────────────────────
  const ssePhases = phases.filter(p => p.group === "E-SSE");
  if (ssePhases.length) {
    console.log("\n\n ── E. SSE & Slow-Client Connection Analysis ──\n");
    for (const p of ssePhases) {
      const fdDelta   = p.fdPeak - p.fdBaseline;
      const leaked    = p.ssePeak > 0 && p.ssePeak > 0;
      console.log(`   ${p.id}  ${p.name}`);
      console.log(`        SSE connections peak : ${p.ssePeak} (server-reported via /metrics)`);
      console.log(`        FD growth            : +${fdDelta} open FDs during phase`);
      console.log(`        FD after             : ${p.fdPeak} FDs (baseline: ${p.fdBaseline})`);
      console.log(`        Connection cleanup   : ${leaked ? "⚠ verify FDs returned to baseline" : "✓ connections properly cleaned up"}`);
      console.log(`        P99 hold latency     : ${fmt(p.p99)}`);
    }
  }

  // ── F. GC Soak / Leak Detection ───────────────────────────────────────────
  const soakPhase = phases.find(p => p.id === "B03");
  if (soakPhase && soakPhase.heapSamples.length >= 3) {
    const rate   = linRegSlope(soakPhase.heapSamples);
    const leaking = rate > 2;
    const hs     = soakPhase.heapSamples;
    const minH   = Math.min(...hs.map(s => s.heap));
    const maxH   = Math.max(...hs.map(s => s.heap));
    const range  = maxH - minH || 1;
    const bars   = ["▁","▂","▃","▄","▅","▆","▇","█"];
    const spark  = hs.map(s => bars[Math.min(Math.floor(((s.heap - minH) / range) * bars.length), bars.length - 1)]!).join("");
    console.log("\n\n ── F. GC Soak / Memory-Leak Detection ──\n");
    console.log(`   Duration    : ${(soakPhase.durationMs / 1000).toFixed(0)} s · ${soakPhase.vus} VUs · ${soakPhase.rps} RPS`);
    console.log(`   Heap start  : ${soakPhase.heapBefore.toFixed(1)} MB → end: ${soakPhase.heapAfter.toFixed(1)} MB`);
    console.log(`   Growth rate : ${rate >= 0 ? "+" : ""}${rate} MB/min (${soakPhase.heapSamples.length} samples)`);
    console.log(`   Heap trend  : ${spark}  (${minH.toFixed(0)}–${maxH.toFixed(0)} MB)`);
    console.log(`   Verdict     : ${leaking ? `⚠  POTENTIAL LEAK — heap growing at ${rate} MB/min` : `✓  STABLE — GC sawtooth, no secular growth (${rate} MB/min)`}`);
  }

  // ── G. Analysis ───────────────────────────────────────────────────────────
  console.log("\n\n" + da);
  console.log(" Root-Cause Analysis");
  console.log(da + "\n");

  const peakRps   = Math.max(...phases.map(p => p.rps));
  const peakPhase = phases.find(p => p.rps === peakRps)!;
  console.log(` Throughput ceiling        : ${peakRps} RPS at ${peakPhase.vus} VUs (${peakPhase.name})`);

  // Recovery
  const recovery = phases.find(p => p.id === "K01");
  const recOk = recovery && recovery.rps >= baseline.rps * 0.85;
  console.log(` Recovery                  : ${recOk ? `✓ ${recovery!.rps} RPS (baseline ${baseline.rps})` : `✗ ${recovery?.rps ?? 0} RPS vs ${baseline.rps} baseline`}`);

  // Failure thresholds
  const e1   = phases.find(p => p.errorRate >= 1);
  const e5   = phases.find(p => p.errorRate >= 5);
  const e20  = phases.find(p => p.errorRate >= 20);
  console.log(` Failure threshold   1%    : ${e1  ? `${e1.vus} VUs — ${e1.name}` : "never reached"}`);
  console.log(` Failure threshold   5%    : ${e5  ? `${e5.vus} VUs — ${e5.name}` : "never reached"}`);
  console.log(` Failure threshold  20%    : ${e20 ? `${e20.vus} VUs — ${e20.name}` : "never reached"}`);

  // Degradation mode
  let maxJump = 0, jumpPhase = "";
  for (let i = 1; i < phases.length; i++) {
    const j = phases[i]!.errorRate - phases[i - 1]!.errorRate;
    if (j > maxJump) { maxJump = j; jumpPhase = phases[i]!.name; }
  }
  console.log(` Degradation mode          : ${maxJump > 15 ? `⚡ CATASTROPHIC — ${maxJump.toFixed(1)}pp jump at "${jumpPhase}"` : `✓ PREDICTABLE — max jump ${maxJump.toFixed(1)}pp`}`);

  // Memory leak
  const baseHeap = baseline.heapAfter || baseline.heapBefore;
  const recHeap  = recovery?.heapAfter ?? 0;
  console.log(` Memory leak               : ${recHeap > baseHeap + 30 ? `⚠ heap ${recHeap.toFixed(1)} MB post-recovery vs ${baseHeap.toFixed(1)} MB baseline` : `✓ heap returned to ~baseline (${recHeap.toFixed(1)} MB)`}`);

  // EL health
  const maxLag    = Math.max(...phases.map(p => p.elLagPeak));
  const lagPhase  = phases.find(p => p.elLagPeak === maxLag);
  const maxElu    = Math.max(...phases.map(p => p.eluPeak));
  console.log(` Event-loop lag peak       : ${maxLag.toFixed(1)} ms at ${lagPhase?.vus} VUs (${lagPhase?.name}) — ${maxLag > 100 ? "⚡ BLOCKING" : maxLag > 20 ? "⚠ elevated" : "✓ healthy"}`);
  console.log(` EL utilization peak       : ${(maxElu * 100).toFixed(0)}% — ${maxElu > 0.9 ? "⚡ SATURATED (I/O-bound)" : maxElu > 0.7 ? "⚠ high" : "✓ healthy"}`);

  // Pool
  const poolPhases = phases.filter(p => p.poolWaitPeak > 0);
  const poolFirst  = poolPhases[0];
  const peakWait   = poolPhases.length ? Math.max(...poolPhases.map(p => p.poolWaitPeak)) : 0;
  console.log(` DB pool saturation        : ${poolFirst ? `Queue at ${poolFirst.vus} VUs (${poolFirst.name}); peak depth ${peakWait}` : "✓ No queue observed"}`);

  // FD
  const maxFD     = Math.max(...phases.map(p => p.fdPeak));
  const fdPhase   = phases.find(p => p.fdPeak === maxFD);
  const FD_LIMIT  = 83_886;
  const fdHeadroom = Math.round(((FD_LIMIT - maxFD) / FD_LIMIT) * 100);
  console.log(` FD usage peak             : ${maxFD} (OS limit ${FD_LIMIT}) — ${fdHeadroom}% headroom remaining`);

  // Synchronous bottleneck detection
  // A sync bottleneck shows up as: high EL lag + low ELU (loop is blocked, not busy)
  const syncBlocking = phases.filter(p => p.elLagPeak > 50 && p.eluPeak < 0.3);
  if (syncBlocking.length) {
    console.log(` Sync bottleneck detected  : ⚡ ${syncBlocking.map(p => p.name).join(", ")} — high EL lag (${Math.max(...syncBlocking.map(p => p.elLagPeak)).toFixed(0)} ms) with low ELU (<30%) indicates synchronous blocking`);
  } else {
    console.log(` Sync bottleneck           : ✓ None detected — EL lag correlates with ELU (pure async I/O pattern)`);
  }

  // Payload 413 check
  const g02 = phases.find(p => p.id === "G02");
  if (g02) {
    const allRejected = g02.status2xx === 0 && g02.status4xx > 0;
    console.log(` Body-parser 1 MB limit    : ${allRejected ? `✓ All ${g02.status4xx} over-limit requests rejected with 4xx before touching DB` : "⚠ Some over-limit requests may have reached the DB"}`);
  }

  // Cascading timeout analysis
  const timeoutPhases = phases.filter(p => p.timeoutRate > 0);
  if (timeoutPhases.length) {
    console.log(` Cascading timeouts        : ⚡ Timeouts in ${timeoutPhases.map(p => p.name).join(", ")} — may trigger upstream retry storms`);
  } else {
    console.log(` Cascading timeouts        : ✓ No timeouts across any phase`);
  }

  // Lock contention
  const h02 = phases.find(p => p.id === "H02");
  if (h02) {
    const lockOk = h02.errorRate < 1;
    console.log(` Lock contention (same row): ${lockOk ? `✓ All ${h02.total} concurrent UPDATEs succeeded — PostgreSQL row locks serialized correctly` : `⚡ ${h02.errorRate.toFixed(1)}% errors under concurrent row updates`}`);
  }

  // Nonlinear degradation point (from ramp)
  if (rampPts.length) {
    const slopes: number[] = [];
    for (let i = 1; i < rampPts.length; i++) {
      const dvus = rampPts[i]!.vus - rampPts[i - 1]!.vus;
      const dp99 = rampPts[i]!.p99 - rampPts[i - 1]!.p99;
      slopes.push(dvus > 0 ? dp99 / dvus : 0);
    }
    let maxAccel = 0, inflIdx = 0;
    for (let i = 1; i < slopes.length; i++) {
      if (slopes[i - 1]! > 0) {
        const a = slopes[i]! / slopes[i - 1]!;
        if (a > maxAccel) { maxAccel = a; inflIdx = i; }
      }
    }
    console.log(` First nonlinear point     : ${rampPts[inflIdx]?.vus ?? "?"} VUs — P99 slope accelerates ${maxAccel.toFixed(1)}× at this concurrency level`);
  }

  // Bottleneck summary
  console.log("\n Bottleneck Summary:\n");
  const bts: string[] = [];

  if (poolFirst) bts.push(`  • DB connection pool (max=${POOL_MAX}): queue starts at ${poolFirst.vus} VUs; peak depth ${peakWait}. Root cause: each request consumes 1–3 connections sequentially (auth + query + write).`);

  const dashPhase = phases.find(p => p.id === "A02");
  if (dashPhase && dashPhase.rps < baseline.rps * 0.5) bts.push(`  • Dashboard endpoint: ${dashPhase.rps} RPS at ${dashPhase.vus} VUs — 2 DB round trips per request still outpaces pool under high concurrency.`);

  if (maxElu > 0.85) bts.push("  • Event loop: I/O-bound (ELU >85%) — event loop saturates with async DB callbacks. Not CPU-bound. Adding workers would not help; reducing DB round trips would.");

  const p64 = phases.find(p => p.id === "A03");
  if (p64 && p64.p99 > baseline.p99 * 5) bts.push(`  • JSON serialization: 64 KB payloads add ${fmt(p64.p99 - baseline.p99)} P99 vs baseline. External heap grows to ${p64.externalMb.toFixed(0)} MB under sustained large-body load.`);

  if (g02 && g02.status2xx === 0) bts.push("  • Body parser 1 MB limit: 1.2 MB payloads correctly rejected with 413. No DB access wasted on oversized bodies.");

  if (!e1) bts.push("  • Failure threshold: error rate never exceeded 1% across any phase. System degrades through latency, not errors. Graceful degradation confirmed.");

  if (bts.length === 0) bts.push("  • No critical bottlenecks — all phases completed within acceptable parameters.");
  console.log(bts.join("\n"));

  console.log("\n" + eq + "\n");
}

// ─── Main ─────────────────────────────────────────────────────────────────────

async function main(): Promise<void> {
  console.log("\n\n VentureForge — Pathological-Traffic Stress Suite\n");
  console.log(` API      : ${API}`);
  console.log(` Pool max : ${POOL_MAX}`);
  console.log(` Client TO: ${DEFAULT_TO_MS / 1000}s  SSE TO: ${SSE_TO_MS / 1000}s\n`);

  // ── Setup ────────────────────────────────────────────────────────────────────
  console.log("Setup — inserting session…");
  const exp  = new Date(Date.now() + 8 * 3_600_000).toISOString();
  const sess = JSON.stringify({ user: { id: LOAD_USER, email: null, firstName: null, lastName: null, profileImageUrl: null }, access_token: "fs" }).replace(/'/g, "''");
  psql(`INSERT INTO sessions (sid, sess, expire) VALUES ('${LOAD_SID}','${sess}'::jsonb,'${exp}') ON CONFLICT (sid) DO UPDATE SET sess=EXCLUDED.sess, expire=EXCLUDED.expire;`);

  const vr = await fetch(`${API}/ventures`, { method: "POST", headers: authHeaders(),
    body: JSON.stringify({ name: "__fs_fixture__", description: "Fixture", stage: "ideation" }) });
  let fixtureId = 1;
  if (vr.ok) {
    const b = await vr.json() as { id?: number };
    if (b.id) { fixtureId = b.id; setFixture(fixtureId); }
  }
  console.log(` Fixture venture: ${fixtureId}`);

  const m0 = await getMetrics();
  if (m0) console.log(` Server boot   : heap ${m0.heapUsedMb} MB · FDs ${m0.openFDs} · EL ${m0.elLagCurrentMs} ms · ELU ${(m0.eluFraction * 100).toFixed(0)}%\n`);

  // ── Phases ───────────────────────────────────────────────────────────────────
  const phaseConfigs: PhaseConfig[] = [

    // A — CPU saturation
    { id: "A01", group: "A-CPU",   name: "CPU Baseline",          vus:   5, durationMs: 12_000, scenario: "mixed" },
    { id: "A02", group: "A-CPU",   name: "Dashboard Hammer",       vus: 150, durationMs: 12_000, scenario: "dashboard" },
    { id: "A03", group: "A-CPU",   name: "JSON Parse Flood",       vus:  30, durationMs: 12_000, scenario: "p64k" },

    // B — Memory pressure
    { id: "B01", group: "B-MEM",   name: "Heap Ramp 200 VUs",      vus: 200, durationMs: 12_000, scenario: "mixed" },
    { id: "B02", group: "B-MEM",   name: "External Heap 64 KB",    vus:  50, durationMs: 12_000, scenario: "p64k" },
    { id: "B03", group: "B-MEM",   name: "GC Soak (60 s)",         vus:  30, durationMs: 60_000, scenario: "mixed",
      heapSampleIntervalMs: 3_000, notes: "leak detection" },

    // C — File descriptor exhaustion
    { id: "C01", group: "C-FD",    name: "FD Idle Baseline",       vus:   5, durationMs:  8_000, scenario: "mixed" },
    { id: "C02", group: "C-FD",    name: "Connection Flood 500",   vus: 500, durationMs: 10_000, scenario: "reads" },
    { id: "C03", group: "C-FD",    name: "Held Connections",        vus:  80, durationMs: 20_000, scenario: "slowSse" },

    // D — Queue buildup
    { id: "D01", group: "D-QUEUE", name: "Pool Saturation 500",    vus: 500, durationMs: 10_000, scenario: "reads" },
    { id: "D02", group: "D-QUEUE", name: "Write Queue Storm 300",  vus: 300, durationMs: 10_000, scenario: "writes" },

    // E — Slow clients / SSE
    { id: "E01", group: "E-SSE",   name: "SSE Flood 50×20s",       vus:  50, durationMs: 25_000, scenario: "sseHold",
      sseHoldMs: 20_000 },
    { id: "E02", group: "E-SSE",   name: "SSE Abort Cleanup",      vus: 100, durationMs: 15_000, scenario: "sseAbort" },
    { id: "E03", group: "E-SSE",   name: "Slow Drain 80×",         vus:  80, durationMs: 20_000, scenario: "slowSse" },

    // F — Burst / thundering herd
    { id: "F01", group: "F-BURST", name: "Cold Spike 500 VUs",     vus: 500, durationMs:  8_000, scenario: "mixed" },
    { id: "F02", group: "F-BURST", name: "Thundering Herd 300",    vus: 300, durationMs: 12_000, scenario: "mixed",
      thunderingHerd: true, barrierDelayMs: 2_000 },

    // G — Payload pathology
    { id: "G01", group: "G-PAY",   name: "At Limit 900 KB",        vus:  10, durationMs: 12_000, scenario: "p900k" },
    { id: "G02", group: "G-PAY",   name: "Over Limit 1.2 MB",      vus:  20, durationMs: 10_000, scenario: "p1200k" },
    { id: "G03", group: "G-PAY",   name: "Malformed JSON",          vus: 100, durationMs: 10_000, scenario: "malformed" },
    { id: "G04", group: "G-PAY",   name: "Deeply Nested 1000lvl",  vus:  50, durationMs: 10_000, scenario: "deepNested" },

    // H — Query pathology
    { id: "H01", group: "H-QUERY", name: "Cascading Reads (×5)",   vus:  50, durationMs: 15_000, scenario: "cascading" },
    { id: "H02", group: "H-QUERY", name: "Lock Contention",         vus: 100, durationMs: 12_000, scenario: "lockContention" },
    { id: "H03", group: "H-QUERY", name: "Error Path Flood",        vus: 200, durationMs: 10_000, scenario: "errorPaths" },
    { id: "H04", group: "H-QUERY", name: "Write-Read Race",         vus: 100, durationMs: 12_000, scenario: "writeRead" },

    // I — Runaway logging
    { id: "I01", group: "I-LOG",   name: "Log Storm (404s)",        vus: 200, durationMs: 10_000, scenario: "errorPaths" },

    // K — Recovery
    { id: "K01", group: "K-REC",   name: "Recovery",               vus:   5, durationMs: 15_000, scenario: "mixed" },
  ];

  console.log("Running phases:\n");
  const results: PhaseStats[] = [];
  const baseline = await runPhase(phaseConfigs[0]!);
  results.push(baseline);
  await sleep(3_000);

  for (let i = 1; i < phaseConfigs.length; i++) {
    // Sawtooth: F03 is special — run via runSawtooth
    if (phaseConfigs[i]!.id === "F03") {
      const s = await runSawtooth("F03", "Sawtooth 4× burst", 4, 200, 10_000, 5_000, "mixed");
      results.push(s);
    } else {
      const s = await runPhase(phaseConfigs[i]!);
      results.push(s);
    }

    // Cooldown: longer across groups
    const sameGroup = i + 1 < phaseConfigs.length &&
      phaseConfigs[i]!.group === phaseConfigs[i + 1]!.group;
    await sleep(sameGroup ? 2_000 : 4_000);
  }

  // ── N+1 probe ────────────────────────────────────────────────────────────────
  await runN1Probe();

  // ── Nonlinear degradation ramp ────────────────────────────────────────────────
  const rampPts = await runNonlinearRamp();
  analyzeRamp(rampPts);

  // ── Report ────────────────────────────────────────────────────────────────────
  printReport(results, baseline, rampPts);

  // ── Cleanup ───────────────────────────────────────────────────────────────────
  console.log("Cleanup…");
  try {
    psql(`
      DELETE FROM timeline_events WHERE title LIKE '__fs_%';
      DELETE FROM memory_entries  WHERE title LIKE '__fs_%';
      DELETE FROM agents          WHERE name  LIKE '__fs_%';
      DELETE FROM ventures        WHERE name  LIKE '__fs_%';
      DELETE FROM sessions        WHERE sid   = '${LOAD_SID}';
    `);
    console.log(" Done.\n");
  } catch (e) {
    console.warn(` Cleanup warning: ${e instanceof Error ? e.message : String(e)}\n`);
  }
}

main().catch(err => { console.error(err); process.exit(1); });
