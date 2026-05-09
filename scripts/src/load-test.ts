/**
 * VentureForge — Comprehensive Load Test Suite
 *
 * Stress-tests the application across 8 dimensions:
 *   CPU      — concurrency ramp + dashboard aggregation hammer
 *   Memory   — large / huge / massive payload series (8 KB → 64 KB → 256 KB)
 *   Storage  — raw INSERT storm, FK cascade pressure
 *   Network  — connection-count ceiling, pool queue exhaustion
 *   Latency  — P50 / P95 / P99 / P99.9 / Max at every concurrency level
 *   EL Lag   — event-loop lag (ms) and utilization (0–1) via server metrics
 *   Leaks    — 120-second soak with linear-regression heap-growth rate (MB/min)
 *   Recovery — RPS / latency return to baseline after overload
 *
 * Phase groups
 * ────────────
 *   A  Concurrency Ramp      L01–L05   5 → 200 VUs mixed workload
 *   B  Workload Types        L06–L08   writes / reads / dashboard at 150 VUs
 *   C  Insert Throughput     L09       200 VUs, INSERT-only
 *   D  Payload Size Series   L10–L12   8 KB · 64 KB · 256 KB bodies
 *   E  Pool Exhaustion       L13–L14   300 VUs → 500 VUs (find hard ceiling)
 *   F  Pathological Patterns L15–L16   instant spike · thundering herd
 *   G  Soak / Leak Detection L17       25 VUs × 120 s with heap sampling
 *   H  Recovery              L18       5 VUs × 15 s
 *
 * Metrics per phase
 * ─────────────────
 *   RPS · P50 / P95 / P99 / P99.9 / Max · Err% · T/O% ·
 *   Heap Before/After/Δ · RSS · EL Lag Peak · EL Utilization ·
 *   DB Pool Wait Peak/Avg
 *
 * Usage
 * ─────
 *   pnpm --filter @workspace/scripts run load-test
 */

import crypto from "node:crypto";
import { execSync } from "node:child_process";

// ─── Environment ──────────────────────────────────────────────────────────────

const DATABASE_URL = process.env.DATABASE_URL;
if (!DATABASE_URL) throw new Error("DATABASE_URL is required");
const SESSION_SECRET = process.env.SESSION_SECRET;
if (!SESSION_SECRET) throw new Error("SESSION_SECRET is required");

const API              = "http://localhost:80/api";
const REQUEST_TO_MS    = 15_000; // client-side per-request abort
const POOL_MAX         = 20;

// ─── Auth ─────────────────────────────────────────────────────────────────────

const LOAD_SID  = "__load_test_sid__";
const LOAD_USER = "__load_test_user__";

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

// ─── Payload factories ────────────────────────────────────────────────────────

const PAYLOAD_8K   = "A".repeat(8_192);
const PAYLOAD_64K  = "B".repeat(65_536);
const PAYLOAD_256K = "C".repeat(262_144);

// ─── Types ────────────────────────────────────────────────────────────────────

interface RequestResult {
  status:      number;
  latencyMs:   number;
  timedOut:    boolean;
  serverError: boolean;
}

interface ServerMetrics {
  heapUsedMb:    number;
  heapTotalMb:   number;
  rssMb:         number;
  externalMb:    number;
  arrayBufMb:    number;
  elLagCurrentMs: number;
  elLagP99Ms:    number;
  eluFraction:   number;   // 0–1
  poolTotal:     number;
  poolIdle:      number;
  poolWaiting:   number;
  uptime:        number;
}

interface HeapSample { t: number; heap: number }

interface PhaseStats {
  id:             string;
  name:           string;
  group:          string;
  vus:            number;
  durationMs:     number;
  elapsedMs:      number;
  total:          number;
  rps:            number;
  p50:            number;
  p95:            number;
  p99:            number;
  p999:           number;
  maxLatency:     number;
  status2xx:      number;
  status4xx:      number;
  status5xx:      number;
  networkErr:     number;
  errorRate:      number;
  timeoutRate:    number;
  heapBefore:     number;
  heapAfter:      number;
  heapGrowth:     number;
  rssBefore:      number;
  rssAfter:       number;
  externalMb:     number;
  arrayBufMb:     number;
  elLagPeak:      number;
  elLagAvg:       number;
  eluPeak:        number;
  poolWaitPeak:   number;
  poolWaitAvg:    number;
  heapSamples:    HeapSample[];
  scenario:       string;
}

// ─── Server metrics ───────────────────────────────────────────────────────────

const mb = (n?: number) => Math.round(((n ?? 0) / 1024 / 1024) * 10) / 10;

async function getServerMetrics(): Promise<ServerMetrics | null> {
  try {
    const res = await fetch(`${API}/healthz/metrics`, {
      signal: AbortSignal.timeout(3_000),
    });
    if (!res.ok) return null;
    const j = await res.json() as {
      memory?:    { heapUsed?: number; heapTotal?: number; rss?: number; external?: number; arrayBuffers?: number };
      eventLoop?: { lagCurrentMs?: number; lagP99Ms?: number; utilization?: number };
      dbPool?:    { total?: number; idle?: number; waiting?: number };
      uptime?:    number;
    };
    return {
      heapUsedMb:     mb(j.memory?.heapUsed),
      heapTotalMb:    mb(j.memory?.heapTotal),
      rssMb:          mb(j.memory?.rss),
      externalMb:     mb(j.memory?.external),
      arrayBufMb:     mb(j.memory?.arrayBuffers),
      elLagCurrentMs: j.eventLoop?.lagCurrentMs ?? 0,
      elLagP99Ms:     j.eventLoop?.lagP99Ms     ?? 0,
      eluFraction:    j.eventLoop?.utilization  ?? 0,
      poolTotal:      j.dbPool?.total   ?? 0,
      poolIdle:       j.dbPool?.idle    ?? 0,
      poolWaiting:    j.dbPool?.waiting ?? 0,
      uptime:         j.uptime          ?? 0,
    };
  } catch { return null; }
}

// ─── Stats helpers ────────────────────────────────────────────────────────────

function pct(sorted: number[], p: number): number {
  if (!sorted.length) return 0;
  return sorted[Math.min(Math.floor((sorted.length * p) / 100), sorted.length - 1)]!;
}

function avg(arr: number[]): number {
  if (!arr.length) return 0;
  return Math.round(arr.reduce((a, b) => a + b, 0) / arr.length);
}

function fmt(ms: number): string {
  return ms >= 1000 ? `${(ms / 1000).toFixed(1)}s` : `${ms}ms`;
}

/**
 * Linear regression slope (y per unit x) for leak-rate calculation.
 * Returns MB/min when x is in minutes and y is in MB.
 */
function linRegSlope(pts: HeapSample[]): number {
  if (pts.length < 3) return 0;
  const n  = pts.length;
  const t0 = pts[0]!.t;
  const xs = pts.map(p => (p.t - t0) / 60_000);
  const ys = pts.map(p => p.heap);
  const sx = xs.reduce((a, b) => a + b, 0);
  const sy = ys.reduce((a, b) => a + b, 0);
  const sxy = xs.reduce((a, x, i) => a + x * ys[i]!, 0);
  const sx2 = xs.reduce((a, x) => a + x * x, 0);
  const denom = n * sx2 - sx * sx;
  if (Math.abs(denom) < 1e-9) return 0;
  return Math.round(((n * sxy - sx * sy) / denom) * 10) / 10;
}

// ─── Request helpers ──────────────────────────────────────────────────────────

async function timedFetch(url: string, opts: RequestInit): Promise<RequestResult> {
  const start = Date.now();
  const ctrl  = new AbortController();
  const timer = setTimeout(() => ctrl.abort(), REQUEST_TO_MS);
  try {
    const res = await fetch(url, { ...opts, signal: ctrl.signal });
    await res.text();
    return { status: res.status, latencyMs: Date.now() - start, timedOut: false, serverError: res.status >= 500 };
  } catch (e: unknown) {
    const timedOut = e instanceof Error && (e.name === "AbortError" || e.name === "TimeoutError");
    return { status: 0, latencyMs: Date.now() - start, timedOut, serverError: true };
  } finally {
    clearTimeout(timer);
  }
}

// ─── Scenarios ────────────────────────────────────────────────────────────────

let _vctr = 0;
let _mctr = 0;
let _tctr = 0;
let _fixtureVentureId = 1;

function setFixtureVentureId(id: number) { _fixtureVentureId = id; }

const S = {
  readVentures:  (): Promise<RequestResult> => timedFetch(`${API}/ventures`,  { headers: authHeaders() }),
  readAgents:    (): Promise<RequestResult> => timedFetch(`${API}/agents`,    { headers: authHeaders() }),
  readTimeline:  (): Promise<RequestResult> => timedFetch(`${API}/timeline`,  { headers: authHeaders() }),
  readMemory:    (): Promise<RequestResult> => timedFetch(`${API}/memory`,    { headers: authHeaders() }),
  readDashboard: (): Promise<RequestResult> => timedFetch(`${API}/dashboard`, { headers: authHeaders() }),

  writeVenture: (): Promise<RequestResult> => {
    const n = ++_vctr;
    return timedFetch(`${API}/ventures`, {
      method: "POST", headers: authHeaders(),
      body: JSON.stringify({ name: `__load_v${n}_${Date.now()}__`, description: `LT${n}`, stage: "ideation" }),
    });
  },

  writeTimeline: (): Promise<RequestResult> => {
    const n = ++_tctr;
    return timedFetch(`${API}/timeline`, {
      method: "POST", headers: authHeaders(),
      body: JSON.stringify({ ventureId: _fixtureVentureId, eventType: "note", title: `__load_tl${n}__`, description: `LT${n}` }),
    });
  },

  writeMemory: (): Promise<RequestResult> => {
    const n = ++_mctr;
    return timedFetch(`${API}/memory`, {
      method: "POST", headers: authHeaders(),
      body: JSON.stringify({ ventureId: _fixtureVentureId, title: `__load_m${n}_${Date.now()}__`, content: `LT${n}` }),
    });
  },

  writeMemory8K: (): Promise<RequestResult> => {
    const n = ++_mctr;
    return timedFetch(`${API}/memory`, {
      method: "POST", headers: authHeaders(),
      body: JSON.stringify({ ventureId: _fixtureVentureId, title: `__load_8k${n}_${Date.now()}__`, content: PAYLOAD_8K }),
    });
  },

  writeMemory64K: (): Promise<RequestResult> => {
    const n = ++_mctr;
    return timedFetch(`${API}/memory`, {
      method: "POST", headers: authHeaders(),
      body: JSON.stringify({ ventureId: _fixtureVentureId, title: `__load_64k${n}_${Date.now()}__`, content: PAYLOAD_64K }),
    });
  },

  writeMemory256K: (): Promise<RequestResult> => {
    const n = ++_mctr;
    return timedFetch(`${API}/memory`, {
      method: "POST", headers: authHeaders(),
      body: JSON.stringify({ ventureId: _fixtureVentureId, title: `__load_256k${n}_${Date.now()}__`, content: PAYLOAD_256K }),
    });
  },
};

type ScenarioFn = () => Promise<RequestResult>;

const POOLS: Record<string, ScenarioFn[]> = {
  mixed:     [S.readVentures, S.readAgents, S.readTimeline, S.readDashboard, S.writeVenture, S.writeTimeline, S.writeMemory],
  reads:     [S.readVentures, S.readAgents, S.readTimeline, S.readDashboard, S.readMemory],
  writes:    [S.writeVenture, S.writeTimeline, S.writeMemory],
  timeline:  [S.writeTimeline],
  dashboard: [S.readDashboard],
  p8k:       [S.writeMemory8K],
  p64k:      [S.writeMemory64K],
  p256k:     [S.writeMemory256K],
};

// ─── VU loop ──────────────────────────────────────────────────────────────────

interface MonitorSamples {
  poolWaiting: number[];
  elLag:       number[];
  elu:         number[];
}

async function vuLoop(fns: ScenarioFn[], endTime: number, mon: MonitorSamples): Promise<RequestResult[]> {
  const results: RequestResult[] = [];
  let i = 0;
  while (Date.now() < endTime) {
    const fn = fns[i % fns.length]!;
    i++;
    results.push(await fn());
    if (i % 15 === 0) {
      const m = await getServerMetrics();
      if (m) {
        if (m.poolWaiting > 0) mon.poolWaiting.push(m.poolWaiting);
        mon.elLag.push(m.elLagCurrentMs);
        mon.elu.push(m.eluFraction);
      }
    }
  }
  return results;
}

// ─── Phase runner ─────────────────────────────────────────────────────────────

interface PhaseConfig {
  id:       string;
  name:     string;
  group:    string;
  vus:      number;
  durationMs: number;
  scenario: string;
  /** Sample heap every N ms during the phase (for soak test). 0 = off. */
  heapSampleIntervalMs?: number;
}

async function runPhase(cfg: PhaseConfig): Promise<PhaseStats> {
  const fns = POOLS[cfg.scenario] ?? POOLS.mixed!;
  const mon: MonitorSamples = { poolWaiting: [], elLag: [], elu: [] };
  const heapSamples: HeapSample[] = [];

  process.stdout.write(
    `  ${cfg.id.padEnd(4)} ${cfg.name.padEnd(26)} ${String(cfg.vus).padStart(4)} VUs × ${(cfg.durationMs / 1000).toFixed(0)}s … `,
  );

  const mBefore   = await getServerMetrics();
  const phaseStart = Date.now();
  const endTime   = phaseStart + cfg.durationMs;

  // Optional periodic heap sampler (for soak phases)
  let heapSamplerTimer: ReturnType<typeof setInterval> | undefined;
  if (cfg.heapSampleIntervalMs) {
    heapSamplerTimer = setInterval(async () => {
      const m = await getServerMetrics();
      if (m) heapSamples.push({ t: Date.now(), heap: m.heapUsedMb });
    }, cfg.heapSampleIntervalMs);
  }

  const vuResults = await Promise.all(
    Array.from({ length: cfg.vus }, () => vuLoop(fns, endTime, mon)),
  );

  if (heapSamplerTimer) clearInterval(heapSamplerTimer);

  const elapsedMs = Date.now() - phaseStart;
  const mAfter    = await getServerMetrics();

  const all = vuResults.flat();
  const total = all.length;

  const s2xx  = all.filter(r => r.status >= 200 && r.status < 300).length;
  const s4xx  = all.filter(r => r.status >= 400 && r.status < 500).length;
  const s5xx  = all.filter(r => r.status >= 500 && r.status < 600).length;
  const tout  = all.filter(r => r.timedOut).length;
  const netErr = all.filter(r => r.status === 0 && !r.timedOut).length;
  const srvErr = all.filter(r => r.serverError).length;

  const lats = all.map(r => r.latencyMs).sort((a, b) => a - b);
  const p50  = pct(lats, 50);
  const p95  = pct(lats, 95);
  const p99  = pct(lats, 99);
  const p999 = pct(lats, 99.9);
  const maxL = lats[lats.length - 1] ?? 0;

  const rps        = Math.round(total / (elapsedMs / 1000));
  const errorRate  = total ? (srvErr / total) * 100 : 0;
  const timeoutRate = total ? (tout  / total) * 100 : 0;

  const heapBefore   = mBefore?.heapUsedMb ?? 0;
  const heapAfter    = mAfter?.heapUsedMb  ?? 0;
  const rssBefore    = mBefore?.rssMb       ?? 0;
  const rssAfter     = mAfter?.rssMb        ?? 0;

  const poolWaitPeak = mon.poolWaiting.length ? Math.max(...mon.poolWaiting) : 0;
  const poolWaitAvg  = avg(mon.poolWaiting);
  const elLagPeak    = mon.elLag.length ? Math.max(...mon.elLag) : 0;
  const elLagAvg     = mon.elLag.length ? Math.round(avg(mon.elLag) * 100) / 100 : 0;
  const eluPeak      = mon.elu.length   ? Math.max(...mon.elu) : 0;

  const errTag  = srvErr > 0 ? ` ⚡ ${srvErr} err` : "";
  const toutTag = tout   > 0 ? ` ⏱ ${tout} T/O`  : "";
  console.log(`${total} req @ ${rps} RPS · P99 ${fmt(p99)}${errTag}${toutTag}`);

  return {
    id: cfg.id, name: cfg.name, group: cfg.group,
    vus: cfg.vus, durationMs: cfg.durationMs, elapsedMs,
    total, rps,
    p50, p95, p99, p999, maxLatency: maxL,
    status2xx: s2xx, status4xx: s4xx, status5xx: s5xx, networkErr: netErr,
    errorRate, timeoutRate,
    heapBefore, heapAfter, heapGrowth: Math.round((heapAfter - heapBefore) * 10) / 10,
    rssBefore, rssAfter,
    externalMb:  mAfter?.externalMb  ?? 0,
    arrayBufMb:  mAfter?.arrayBufMb  ?? 0,
    elLagPeak:   Math.round(elLagPeak  * 100) / 100,
    elLagAvg,
    eluPeak:     Math.round(eluPeak    * 1000) / 1000,
    poolWaitPeak, poolWaitAvg,
    heapSamples,
    scenario: cfg.scenario,
  };
}

// ─── Report ───────────────────────────────────────────────────────────────────

function printReport(phases: PhaseStats[], baseline: PhaseStats): void {
  const W = 120;
  const eq = "═".repeat(W);
  const da = "─".repeat(W);

  console.log("\n" + eq);
  console.log((" VentureForge — Comprehensive Load Test Report").padEnd(W));
  console.log(eq);

  // ── A. Throughput & Latency ─────────────────────────────────────────────────
  console.log("\n ── A. Throughput & Latency ──\n");
  console.log(" ID    Group  Name                        VUs    RPS   P50      P95      P99    P99.9     Max     2xx  Err%  T/O%");
  console.log(" " + da.slice(1));
  for (const p of phases) {
    const rpsTag = p.rps > baseline.rps * 1.1 ? "↑" : p.rps < baseline.rps * 0.9 ? "↓" : " ";
    console.log([
      ` ${p.id.padEnd(5)}`,
      p.group.padEnd(6),
      p.name.padEnd(27),
      String(p.vus).padStart(5),
      `${rpsTag}${String(p.rps).padStart(5)}`,
      fmt(p.p50).padStart(8),
      fmt(p.p95).padStart(8),
      fmt(p.p99).padStart(8),
      fmt(p.p999).padStart(8),
      fmt(p.maxLatency).padStart(8),
      String(p.status2xx).padStart(7),
      `${p.errorRate.toFixed(1)}%`.padStart(5),
      `${p.timeoutRate.toFixed(1)}%`.padStart(5),
    ].join("  "));
  }

  // ── B. Memory & Event-Loop ──────────────────────────────────────────────────
  console.log("\n\n ── B. Memory & Event-Loop Health ──\n");
  console.log(" ID    Name                       Heap Before  Heap After  Heap Δ    RSS After  External  EL Lag Peak  ELU Peak");
  console.log(" " + da.slice(1));
  for (const p of phases) {
    const grow = p.heapGrowth >= 0 ? `+${p.heapGrowth.toFixed(1)}` : `${p.heapGrowth.toFixed(1)}`;
    const flag  = p.heapGrowth > 40 ? " ⚠" : "  ";
    const elFlag = p.elLagPeak > 50  ? " ⚡" : p.elLagPeak > 10 ? " ⚠" : "  ";
    const eluStr = `${(p.eluPeak * 100).toFixed(0)}%`;
    console.log([
      ` ${p.id.padEnd(5)}`,
      p.name.padEnd(26),
      `${p.heapBefore.toFixed(1)} MB`.padStart(11),
      `${p.heapAfter.toFixed(1)} MB`.padStart(11),
      `${flag}${grow} MB`.padStart(10),
      `${p.rssAfter.toFixed(1)} MB`.padStart(11),
      `${p.externalMb.toFixed(1)} MB`.padStart(10),
      `${p.elLagPeak.toFixed(1)} ms${elFlag}`.padStart(14),
      eluStr.padStart(8),
    ].join("  "));
  }

  // ── C. DB Pool Pressure ─────────────────────────────────────────────────────
  console.log("\n\n ── C. DB Connection Pool (max=" + POOL_MAX + ") ──\n");
  console.log(" ID    Name                       VUs    Pool Wait Peak  Pool Wait Avg  Util Est");
  console.log(" " + da.slice(1));
  for (const p of phases) {
    const util = p.vus > POOL_MAX ? Math.min(100, Math.round((POOL_MAX / p.vus) * 100)) : 100;
    const wFlag = p.poolWaitPeak > 100 ? " ⚡" : p.poolWaitPeak > 20 ? " ⚠" : "  ";
    console.log([
      ` ${p.id.padEnd(5)}`,
      p.name.padEnd(26),
      String(p.vus).padStart(5),
      `${p.poolWaitPeak}${wFlag}`.padStart(16),
      String(p.poolWaitAvg || "—").padStart(14),
      `${util}%`.padStart(9),
    ].join("  "));
  }

  // ── D. Payload Size Impact ──────────────────────────────────────────────────
  const payloadPhases = phases.filter(p => ["L10", "L11", "L12"].includes(p.id));
  if (payloadPhases.length > 0) {
    console.log("\n\n ── D. Payload Size Impact (Network + Serialization) ──\n");
    const sizeMap: Record<string, string> = { L10: "~8 KB", L11: "~64 KB", L12: "~256 KB" };
    console.log(" ID    Payload   VUs  RPS    P50      P99    P99.9    Heap Δ   MB/req est");
    console.log(" " + da.slice(1));
    for (const p of payloadPhases) {
      const sizeBytes = p.id === "L10" ? 8_192 : p.id === "L11" ? 65_536 : 262_144;
      const mbPerReq  = Math.round((sizeBytes / 1024 / 1024) * 100) / 100;
      console.log([
        ` ${p.id.padEnd(5)}`,
        (sizeMap[p.id] ?? "?").padEnd(9),
        String(p.vus).padStart(4),
        String(p.rps).padStart(5),
        fmt(p.p50).padStart(8),
        fmt(p.p99).padStart(8),
        fmt(p.p999).padStart(8),
        `${(p.heapGrowth >= 0 ? "+" : "") + p.heapGrowth.toFixed(1)} MB`.padStart(9),
        `${mbPerReq} MB`.padStart(11),
      ].join("  "));
    }
    // Serialization overhead per KB
    if (payloadPhases.length >= 2) {
      const p8  = payloadPhases.find(p => p.id === "L10");
      const p64 = payloadPhases.find(p => p.id === "L11");
      const p256 = payloadPhases.find(p => p.id === "L12");
      if (p8 && p64) {
        const latPerKb = ((p64.p99 - p8.p99) / ((65_536 - 8_192) / 1024)).toFixed(2);
        console.log(`\n   Serialization cost  8KB→64KB  : ${latPerKb} ms/KB (P99 delta)`);
      }
      if (p64 && p256) {
        const latPerKb2 = ((p256.p99 - p64.p99) / ((262_144 - 65_536) / 1024)).toFixed(2);
        console.log(`   Serialization cost 64KB→256KB : ${latPerKb2} ms/KB (P99 delta)`);
      }
    }
  }

  // ── E. Soak Test — Leak Detection ──────────────────────────────────────────
  const soakPhase = phases.find(p => p.id === "L17");
  if (soakPhase && soakPhase.heapSamples.length >= 3) {
    const rate = linRegSlope(soakPhase.heapSamples);
    const isLeaking = rate > 2; // >2 MB/min = meaningful leak
    console.log("\n\n ── E. Soak Test — 120-Second Leak Detection ──\n");
    console.log(`   Duration   : ${(soakPhase.durationMs / 1000).toFixed(0)} s`);
    console.log(`   VUs        : ${soakPhase.vus}`);
    console.log(`   RPS        : ${soakPhase.rps}`);
    console.log(`   Heap start : ${soakPhase.heapBefore.toFixed(1)} MB`);
    console.log(`   Heap end   : ${soakPhase.heapAfter.toFixed(1)} MB`);
    console.log(`   Heap Δ     : ${soakPhase.heapGrowth >= 0 ? "+" : ""}${soakPhase.heapGrowth.toFixed(1)} MB`);
    console.log(`   Growth rate: ${rate >= 0 ? "+" : ""}${rate} MB/min (linear regression over ${soakPhase.heapSamples.length} samples)`);
    console.log(`   Verdict    : ${isLeaking ? `⚠  POTENTIAL LEAK — heap growing at ${rate} MB/min` : `✓  STABLE — heap growth within GC variation (${rate} MB/min)`}`);

    // Mini sparkline of heap over time
    if (soakPhase.heapSamples.length >= 2) {
      const hs = soakPhase.heapSamples;
      const minH = Math.min(...hs.map(s => s.heap));
      const maxH = Math.max(...hs.map(s => s.heap));
      const range = maxH - minH || 1;
      const bars = ["▁","▂","▃","▄","▅","▆","▇","█"];
      const spark = hs.map(s => bars[Math.min(Math.floor(((s.heap - minH) / range) * bars.length), bars.length - 1)]!).join("");
      console.log(`   Heap trend : ${spark}  (${minH.toFixed(0)}–${maxH.toFixed(0)} MB)`);
    }
  }

  // ── F. Analysis ─────────────────────────────────────────────────────────────
  console.log("\n\n" + da);
  console.log(" Analysis");
  console.log(da + "\n");

  // 1. Throughput ceiling
  const peakRps   = Math.max(...phases.map(p => p.rps));
  const peakPhase = phases.find(p => p.rps === peakRps)!;
  console.log(` Throughput ceiling     : ${peakRps} RPS at ${peakPhase.vus} VUs (${peakPhase.name})`);

  // 2. Scaling efficiency (how well RPS scales with VUs beyond baseline)
  const l04 = phases.find(p => p.id === "L04");
  if (l04) {
    const vuRatio  = l04.vus / baseline.vus;
    const rpsRatio = l04.rps / baseline.rps;
    const efficiency = Math.round((rpsRatio / vuRatio) * 100);
    console.log(` Scaling efficiency     : ${efficiency}% (${vuRatio}× VUs → ${rpsRatio.toFixed(1)}× RPS at L04)`);
  }

  // 3. Recovery
  const l18 = phases.find(p => p.id === "L18");
  const recovered = l18 && l18.rps >= baseline.rps * 0.85;
  console.log(` Recovery               : ${recovered ? `✓ Returned to ${l18!.rps} RPS (baseline ${baseline.rps} RPS)` : `✗ Did not recover — ${l18?.rps ?? 0} RPS vs ${baseline.rps} RPS baseline`}`);

  // 4. Failure threshold
  const err1  = phases.find(p => p.errorRate >= 1);
  const err5  = phases.find(p => p.errorRate >= 5);
  const err20 = phases.find(p => p.errorRate >= 20);
  console.log(` Failure threshold (1%) : ${err1  ? `${err1.vus} VUs — ${err1.name}`  : "never reached"}`);
  console.log(` Failure threshold (5%) : ${err5  ? `${err5.vus} VUs — ${err5.name}`  : "never reached"}`);
  console.log(` Failure threshold (20%): ${err20 ? `${err20.vus} VUs — ${err20.name}` : "never reached"}`);

  // 5. Degradation mode
  let maxJump = 0; let jumpPhase = "";
  for (let i = 1; i < phases.length; i++) {
    const jump = (phases[i]!.errorRate) - (phases[i - 1]!.errorRate);
    if (jump > maxJump) { maxJump = jump; jumpPhase = phases[i]!.name; }
  }
  const catastrophic = maxJump > 15;
  console.log(` Degradation mode       : ${catastrophic ? `⚡ CATASTROPHIC — error rate jumped ${maxJump.toFixed(1)}pp at "${jumpPhase}"` : `✓ PREDICTABLE — max single-phase error jump: ${maxJump.toFixed(1)}pp`}`);

  // 6. Memory leak assessment (across full run)
  const baseHeap     = baseline.heapAfter || baseline.heapBefore;
  const recoveryHeap = l18?.heapAfter ?? 0;
  const totalGrowth  = phases.reduce((a, p) => a + Math.max(p.heapGrowth, 0), 0);
  const leaked       = recoveryHeap > baseHeap + 30;
  console.log(` Memory leak            : ${leaked ? `⚠ POTENTIAL — heap ${recoveryHeap.toFixed(1)} MB post-recovery vs ${baseHeap.toFixed(1)} MB baseline` : `✓ NO LEAK — post-recovery heap ${recoveryHeap.toFixed(1)} MB (+${(recoveryHeap - baseHeap).toFixed(1)} MB from baseline)`}`);
  console.log(`                          Cumulative positive heap growth during run: +${totalGrowth.toFixed(0)} MB`);

  // 7. Event loop
  const maxElLag    = Math.max(...phases.map(p => p.elLagPeak));
  const maxElPhase  = phases.find(p => p.elLagPeak === maxElLag);
  const maxElu      = Math.max(...phases.map(p => p.eluPeak));
  const elBlocking  = maxElLag > 100;
  console.log(` Event-loop lag (peak)  : ${maxElLag.toFixed(1)} ms at ${maxElPhase?.vus} VUs (${maxElPhase?.name}) — ${elBlocking ? "⚡ BLOCKING (>100 ms)" : maxElLag > 20 ? "⚠ elevated" : "✓ healthy"}`);
  console.log(` EL utilization (peak)  : ${(maxElu * 100).toFixed(0)}% — ${maxElu > 0.9 ? "⚡ SATURATED" : maxElu > 0.7 ? "⚠ high" : "✓ healthy"}`);

  // 8. Pool saturation
  const poolPhases = phases.filter(p => p.poolWaitPeak > 0);
  if (poolPhases.length) {
    const first    = poolPhases[0]!;
    const peakWait = Math.max(...poolPhases.map(p => p.poolWaitPeak));
    console.log(` DB pool saturation     : Queue appeared at ${first.vus} VUs (${first.name}); peak queue depth: ${peakWait}`);
  } else {
    console.log(` DB pool saturation     : ✓ No connection queue observed across any phase`);
  }

  // 9. P99 latency multiplier table
  console.log("\n P99 latency multiplier vs baseline:");
  for (const p of phases) {
    const mult = baseline.p99 > 0 ? p.p99 / baseline.p99 : 1;
    const bar  = "█".repeat(Math.min(Math.round(mult * 2), 30));
    const tag  = mult >= 10 ? " ⚡ BLOCKING?" : mult >= 5 ? " ⚠ severe" : mult >= 2 ? " △ elevated" : "";
    console.log(`   ${p.id.padEnd(4)} ${p.name.padEnd(26)} ${fmt(p.p99).padStart(8)}  ×${mult.toFixed(1).padStart(5)}  ${bar}${tag}`);
  }

  // 10. Bottleneck root causes
  console.log("\n Bottleneck Root Causes:");
  const bt: string[] = [];

  const maxP99 = Math.max(...phases.map(p => p.p99));
  const maxP99Phase = phases.find(p => p.p99 === maxP99);
  if (maxP99 > 5000) bt.push(`  • Request queue buildup: P99 reached ${fmt(maxP99)} at ${maxP99Phase?.vus} VUs (${maxP99Phase?.name}) — well above the 25s server timeout fence`);

  if (poolPhases.length) {
    const satVus = poolPhases[0]!.vus;
    bt.push(`  • DB connection pool (max=${POOL_MAX}): queue starts at ${satVus} VUs — each request requires 1–2 connections concurrently; pool headroom exhausted at ~${POOL_MAX / 2} concurrent requests`);
  }

  const eluHigh = phases.filter(p => p.eluPeak > 0.7);
  if (eluHigh.length) bt.push(`  • Event-loop utilization >70% in ${eluHigh.length} phase(s) (${eluHigh.map(p => p.name).join(", ")}) — async DB calls occupy the loop; I/O-bound, not CPU-bound`);

  const largeP = phases.find(p => p.id === "L11");
  const baseP  = phases.find(p => p.id === "L10");
  if (largeP && baseP && largeP.p99 > baseP.p99 * 2) bt.push(`  • Payload serialization: P99 ${fmt(largeP.p99)} (64 KB) vs ${fmt(baseP.p99)} (8 KB) — JSON encode/decode overhead is linear in payload size`);

  if (totalGrowth > 200) bt.push(`  • Heap pressure: +${totalGrowth.toFixed(0)} MB cumulative growth — GC competes with request handling under sustained load, increasing latency variance`);

  const insertPhase = phases.find(p => p.id === "L09");
  if (insertPhase && insertPhase.rps > 500) bt.push(`  • Insert throughput: ${insertPhase.rps} RPS peak (L09) — DB write path scales well; bottleneck is read-side fan-out via accessibleVentureIds`, );

  if (bt.length === 0) bt.push("  • None significant — all phases completed within acceptable latency and error bounds");
  console.log(bt.join("\n"));

  // 11. Recommendations
  console.log("\n Recommendations:");
  const rec: string[] = [];
  if (poolPhases.length && poolPhases[0]!.vus <= 50)  rec.push(`  • Raise DB pool max beyond ${POOL_MAX} or introduce PgBouncer to handle more concurrent connection demand`);
  if (maxElu > 0.8) rec.push("  • Profile with --prof to identify top async call stacks; consider moving heavy aggregations to materialized views");
  const p256 = phases.find(p => p.id === "L12");
  if (p256 && p256.p99 > 2000) rec.push("  • Add request body size limit (e.g. 100 KB) to prevent 256 KB+ payloads from stalling shared connections");
  if (!err1) rec.push("  • System is stable through all tested concurrency levels; next frontier is 600+ VUs or persistent write-heavy soak with WAL pressure");
  if (rec.length === 0) rec.push("  • No immediate changes required; monitor pool wait depth and EL utilization as traffic grows");
  console.log(rec.join("\n"));

  console.log("\n" + eq + "\n");
}

// ─── Main ─────────────────────────────────────────────────────────────────────

async function main(): Promise<void> {
  console.log("\n\n VentureForge — Comprehensive Load Test Suite \n");
  console.log(` API target     : ${API}`);
  console.log(` Pool max       : ${POOL_MAX} connections`);
  console.log(` Client timeout : ${REQUEST_TO_MS / 1000}s per request`);
  console.log(` Server timeout : 25s per request`);
  console.log(` Phases         : 18  (groups A–H)\n`);

  // ── Setup ────────────────────────────────────────────────────────────────────
  console.log("Setup — inserting load test session…");
  const sessExpire = new Date(Date.now() + 6 * 60 * 60 * 1000).toISOString();
  const sessJson   = JSON.stringify({
    user: { id: LOAD_USER, email: null, firstName: null, lastName: null, profileImageUrl: null },
    access_token: "load-test",
  }).replace(/'/g, "''");
  psql(`
    INSERT INTO sessions (sid, sess, expire)
    VALUES ('${LOAD_SID}', '${sessJson}'::jsonb, '${sessExpire}')
    ON CONFLICT (sid) DO UPDATE SET sess = EXCLUDED.sess, expire = EXCLUDED.expire;
  `);

  const ventureRes = await fetch(`${API}/ventures`, {
    method: "POST", headers: authHeaders(),
    body: JSON.stringify({ name: "__load_fixture_venture__", description: "Fixture for load test", stage: "ideation" }),
  });
  let fixtureId = 1;
  if (ventureRes.ok) {
    const body = await ventureRes.json() as { id?: number };
    if (body.id) { fixtureId = body.id; setFixtureVentureId(fixtureId); }
  }
  console.log(` Fixture venture ID : ${fixtureId}`);

  const initM = await getServerMetrics();
  if (!initM) {
    console.warn("⚠  /api/healthz/metrics unavailable — health columns will show 0");
  } else {
    console.log(` Server at start    : heap ${initM.heapUsedMb} MB · EL lag ${initM.elLagCurrentMs} ms · ELU ${(initM.eluFraction * 100).toFixed(0)}% · pool ${initM.poolTotal}/${POOL_MAX}\n`);
  }

  // ── Phase definitions ────────────────────────────────────────────────────────
  const phases: PhaseConfig[] = [
    // A — Concurrency ramp (mixed workload)
    { id: "L01", group: "A", name: "Baseline",            vus:   5, durationMs:  15_000, scenario: "mixed"   },
    { id: "L02", group: "A", name: "Moderate Load",       vus:  20, durationMs:  15_000, scenario: "mixed"   },
    { id: "L03", group: "A", name: "High Load",           vus:  50, durationMs:  15_000, scenario: "mixed"   },
    { id: "L04", group: "A", name: "Extreme Load",        vus: 100, durationMs:  15_000, scenario: "mixed"   },
    { id: "L05", group: "A", name: "Crushing Load",       vus: 200, durationMs:  12_000, scenario: "mixed"   },

    // B — Workload-type isolation at 150 VUs
    { id: "L06", group: "B", name: "Write Storm",         vus: 150, durationMs:  12_000, scenario: "writes"   },
    { id: "L07", group: "B", name: "Read Flood",          vus: 150, durationMs:  12_000, scenario: "reads"    },
    { id: "L08", group: "B", name: "Dashboard Hammer",    vus: 100, durationMs:  12_000, scenario: "dashboard" },

    // C — Raw INSERT throughput
    { id: "L09", group: "C", name: "Insert Storm",        vus: 200, durationMs:  10_000, scenario: "timeline" },

    // D — Payload size series (memory + network + serialization)
    { id: "L10", group: "D", name: "Payload 8 KB",        vus:  30, durationMs:  12_000, scenario: "p8k"   },
    { id: "L11", group: "D", name: "Payload 64 KB",       vus:  20, durationMs:  12_000, scenario: "p64k"  },
    { id: "L12", group: "D", name: "Payload 256 KB",      vus:  10, durationMs:  12_000, scenario: "p256k" },

    // E — Pool / connection queue exhaustion
    { id: "L13", group: "E", name: "Pool Pressure (300)", vus: 300, durationMs:   8_000, scenario: "reads"  },
    { id: "L14", group: "E", name: "Pool Collapse (500)", vus: 500, durationMs:   5_000, scenario: "reads"  },

    // F — Pathological patterns
    { id: "L15", group: "F", name: "Spike (300 VUs)",     vus: 300, durationMs:   8_000, scenario: "mixed"   },
    { id: "L16", group: "F", name: "Thundering Herd",     vus: 400, durationMs:   5_000, scenario: "writes"  },

    // G — Soak / leak detection
    { id: "L17", group: "G", name: "Soak (120 s)",        vus:  25, durationMs: 120_000, scenario: "mixed",
      heapSampleIntervalMs: 5_000 },

    // H — Recovery
    { id: "L18", group: "H", name: "Recovery",            vus:   5, durationMs:  15_000, scenario: "mixed"   },
  ];

  console.log("Running phases:\n");
  const results: PhaseStats[] = [];

  for (let i = 0; i < phases.length; i++) {
    const stat = await runPhase(phases[i]!);
    results.push(stat);
    if (i < phases.length - 1) {
      // Cool-down: shorter between same-group phases, longer across groups
      const sameGroup = phases[i]!.group === phases[i + 1]!.group;
      await new Promise(r => setTimeout(r, sameGroup ? 2_000 : 4_000));
    }
  }

  // ── Report ───────────────────────────────────────────────────────────────────
  const baseline = results[0]!;
  printReport(results, baseline);

  // ── Cleanup ──────────────────────────────────────────────────────────────────
  console.log("Cleanup — removing load test data…");
  try {
    psql(`
      DELETE FROM timeline_events WHERE title LIKE '__load_%';
      DELETE FROM memory_entries  WHERE title LIKE '__load_%';
      DELETE FROM agents          WHERE name  LIKE '__load_%';
      DELETE FROM ventures        WHERE name  LIKE '__load_%';
      DELETE FROM sessions        WHERE sid   = '${LOAD_SID}';
    `);
    console.log(" Done.\n");
  } catch (e: unknown) {
    console.warn(` Cleanup warning: ${e instanceof Error ? e.message : String(e)}\n`);
  }
}

main().catch(err => { console.error(err); process.exit(1); });
