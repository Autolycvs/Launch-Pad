/**
 * VentureForge — Progressive Load Test Suite
 *
 * Simulates progressive CPU, memory, storage, and network pressure to surface
 * bottlenecks, memory leaks, unbounded queues, blocking operations, and
 * failure thresholds — and reports whether degradation is predictable or
 * catastrophic.
 *
 * Phases
 * ──────
 *   L01  Baseline            5 VUs × 10 s  — healthy reference point
 *   L02  Moderate Load      20 VUs × 12 s  — normal production traffic
 *   L03  High Load          50 VUs × 12 s  — peak traffic
 *   L04  Extreme Load      100 VUs × 10 s  — 10× DB pool limit (pool max=10)
 *   L05  Write-Heavy Burst  60 VUs × 12 s  — inserts-only saturation
 *   L06  Large Payloads     20 VUs × 12 s  — 8 KB bodies, heap pressure
 *   L07  Read Flood        100 VUs × 10 s  — read-only scaling ceiling
 *   L08  Insert Flood      150 VUs × 10 s  — maximum write throughput
 *   L09  Sustained Mix      30 VUs × 20 s  — cumulative degradation over time
 *   L10  Recovery            5 VUs × 10 s  — does the system bounce back?
 *
 * Metrics per phase
 * ─────────────────
 *   RPS · P50 / P95 / P99 / Max latency · success rate · error rate ·
 *   timeout rate · heap growth (MB) · DB pool waiting-queue peak
 *
 * Analysis
 * ────────
 *   Memory-leak detection · pool saturation threshold · failure threshold ·
 *   degradation mode (predictable vs. catastrophic) · bottleneck summary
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

const API = "http://localhost:80/api";
const REQUEST_TIMEOUT_MS = 10_000; // client-side per-request abort

// ─── Auth helpers ─────────────────────────────────────────────────────────────

const LOAD_SID  = "__load_test_sid__";
const LOAD_USER = "__load_test_user__";

function signSid(rawSid: string): string {
  return `${rawSid}.${crypto.createHmac("sha256", SESSION_SECRET!).update(rawSid).digest("hex")}`;
}

const TOKEN = signSid(LOAD_SID);

function authHeaders(): Record<string, string> {
  return { "Content-Type": "application/json", Authorization: `Bearer ${TOKEN}` };
}

// ─── psql helper ──────────────────────────────────────────────────────────────

function psql(sql: string): string {
  return execSync(`psql "${DATABASE_URL}" -t -v ON_ERROR_STOP=1`, {
    input: sql,
    timeout: 30_000,
    env: process.env,
  }).toString().trim();
}

// ─── Types ────────────────────────────────────────────────────────────────────

interface RequestResult {
  status: number;
  latencyMs: number;
  timedOut: boolean;
  serverError: boolean; // 5xx or network failure
}

interface ServerMetrics {
  heapUsedMb: number;
  heapTotalMb: number;
  rssMb: number;
  poolTotal: number;
  poolIdle: number;
  poolWaiting: number;
  uptime: number;
}

interface PhaseStats {
  id: string;
  name: string;
  vus: number;
  durationMs: number;
  elapsedMs: number;
  total: number;
  rps: number;
  p50: number;
  p95: number;
  p99: number;
  maxLatency: number;
  successRate: number;
  errorRate: number;
  clientErrRate: number;
  timeoutRate: number;
  status2xx: number;
  status4xx: number;
  status5xx: number;
  networkErr: number;
  heapBefore: number;
  heapAfter: number;
  heapGrowth: number;
  rssBefore: number;
  rssAfter: number;
  poolWaitingPeak: number;
  poolWaitingSamples: number[];
}

// ─── Server metrics ───────────────────────────────────────────────────────────

async function getServerMetrics(): Promise<ServerMetrics | null> {
  try {
    const res = await fetch(`${API}/healthz/metrics`, {
      signal: AbortSignal.timeout(3_000),
    });
    if (!res.ok) return null;
    const j = await res.json() as {
      memory?: { heapUsed?: number; heapTotal?: number; rss?: number };
      dbPool?: { total?: number; idle?: number; waiting?: number };
      uptime?: number;
    };
    const mb = (n?: number) => Math.round((n ?? 0) / 1024 / 1024 * 10) / 10;
    return {
      heapUsedMb:  mb(j.memory?.heapUsed),
      heapTotalMb: mb(j.memory?.heapTotal),
      rssMb:       mb(j.memory?.rss),
      poolTotal:   j.dbPool?.total   ?? 0,
      poolIdle:    j.dbPool?.idle    ?? 0,
      poolWaiting: j.dbPool?.waiting ?? 0,
      uptime:      j.uptime          ?? 0,
    };
  } catch {
    return null;
  }
}

// ─── Stats helpers ────────────────────────────────────────────────────────────

function percentile(sorted: number[], p: number): number {
  if (sorted.length === 0) return 0;
  return sorted[Math.min(Math.floor((sorted.length * p) / 100), sorted.length - 1)]!;
}

function fmt(n: number): string {
  return n >= 1000 ? `${(n / 1000).toFixed(1)}s` : `${n}ms`;
}

function pct(n: number): string {
  return `${n.toFixed(1)}%`;
}

// ─── Request helpers ──────────────────────────────────────────────────────────

async function timedFetch(url: string, opts: RequestInit): Promise<RequestResult> {
  const start = Date.now();
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), REQUEST_TIMEOUT_MS);
  try {
    const res = await fetch(url, { ...opts, signal: controller.signal });
    await res.text(); // drain body so the socket is returned to the pool
    return {
      status: res.status,
      latencyMs: Date.now() - start,
      timedOut: false,
      serverError: res.status >= 500,
    };
  } catch (e: unknown) {
    const timedOut = e instanceof Error && (e.name === "AbortError" || e.name === "TimeoutError");
    return {
      status: 0,
      latencyMs: Date.now() - start,
      timedOut,
      serverError: true,
    };
  } finally {
    clearTimeout(timer);
  }
}

// ─── Scenario functions ───────────────────────────────────────────────────────

let _vctr = 0;
let _mctr = 0;
let _tctr = 0;
let _fixtureVentureId = 1; // seed venture, created_by IS NULL — accessible to all

function setFixtureVentureId(id: number) { _fixtureVentureId = id; }

const LARGE_VALUE = "L".repeat(8_192); // 8 KB payload

const scenarios = {
  readVentures: (): Promise<RequestResult> =>
    timedFetch(`${API}/ventures`, { headers: authHeaders() }),

  readAgents: (): Promise<RequestResult> =>
    timedFetch(`${API}/agents`, { headers: authHeaders() }),

  readTimeline: (): Promise<RequestResult> =>
    timedFetch(`${API}/timeline`, { headers: authHeaders() }),

  readDashboard: (): Promise<RequestResult> =>
    timedFetch(`${API}/dashboard`, { headers: authHeaders() }),

  writeVenture: (): Promise<RequestResult> => {
    const n = ++_vctr;
    return timedFetch(`${API}/ventures`, {
      method: "POST",
      headers: authHeaders(),
      body: JSON.stringify({
        name: `__load_v${n}_${Date.now()}__`,
        description: `Load test venture ${n}`,
        stage: "ideation",
      }),
    });
  },

  writeTimeline: (): Promise<RequestResult> => {
    const n = ++_tctr;
    return timedFetch(`${API}/timeline`, {
      method: "POST",
      headers: authHeaders(),
      body: JSON.stringify({
        ventureId: _fixtureVentureId,
        eventType: "note",
        title: `__load_tl${n}__`,
        description: `Load test event ${n}`,
      }),
    });
  },

  writeMemory: (): Promise<RequestResult> => {
    const n = ++_mctr;
    return timedFetch(`${API}/memory`, {
      method: "POST",
      headers: authHeaders(),
      body: JSON.stringify({
        ventureId: _fixtureVentureId,
        title: `__load_m${n}_${Date.now()}__`,
        content: `Load test memory entry ${n}`,
      }),
    });
  },

  writeLargeMemory: (): Promise<RequestResult> => {
    const n = ++_mctr;
    return timedFetch(`${API}/memory`, {
      method: "POST",
      headers: authHeaders(),
      body: JSON.stringify({
        ventureId: _fixtureVentureId,
        title: `__load_lg${n}_${Date.now()}__`,
        content: LARGE_VALUE,
      }),
    });
  },
};

type ScenarioFn = () => Promise<RequestResult>;

const SCENARIO_POOLS: Record<string, ScenarioFn[]> = {
  mixed: [
    scenarios.readVentures,
    scenarios.readAgents,
    scenarios.readTimeline,
    scenarios.readDashboard,
    scenarios.writeVenture,
    scenarios.writeTimeline,
    scenarios.writeMemory,
  ],
  writes: [
    scenarios.writeVenture,
    scenarios.writeTimeline,
    scenarios.writeMemory,
  ],
  largeWrites: [scenarios.writeLargeMemory],
  reads: [
    scenarios.readVentures,
    scenarios.readAgents,
    scenarios.readTimeline,
    scenarios.readDashboard,
  ],
  timeline: [scenarios.writeTimeline],
};

// ─── VU loop ──────────────────────────────────────────────────────────────────

async function vuLoop(
  fns: ScenarioFn[],
  endTime: number,
  poolSamples: number[],
): Promise<RequestResult[]> {
  const results: RequestResult[] = [];
  let i = 0;
  while (Date.now() < endTime) {
    const fn = fns[i % fns.length]!;
    i++;
    results.push(await fn());
    // Sparse pool sampling (once every ~20 requests per VU to avoid overwhelming metrics)
    if (i % 20 === 0) {
      const m = await getServerMetrics();
      if (m && m.poolWaiting > 0) poolSamples.push(m.poolWaiting);
    }
  }
  return results;
}

// ─── Phase runner ─────────────────────────────────────────────────────────────

interface PhaseConfig {
  id: string;
  name: string;
  vus: number;
  durationMs: number;
  scenario: string;
}

async function runPhase(cfg: PhaseConfig): Promise<PhaseStats> {
  const fns = SCENARIO_POOLS[cfg.scenario] ?? SCENARIO_POOLS.mixed!;
  const poolSamples: number[] = [];

  process.stdout.write(
    `  ${cfg.id.padEnd(4)} ${cfg.name.padEnd(22)} ${String(cfg.vus).padStart(3)} VUs × ${cfg.durationMs / 1000}s … `,
  );

  const mBefore = await getServerMetrics();
  const endTime = Date.now() + cfg.durationMs;
  const phaseStart = Date.now();

  const vuResults = await Promise.all(
    Array.from({ length: cfg.vus }, () => vuLoop(fns, endTime, poolSamples)),
  );

  const elapsedMs = Date.now() - phaseStart;
  const mAfter = await getServerMetrics();

  const all: RequestResult[] = vuResults.flat();
  const total = all.length;

  const s2xx = all.filter(r => r.status >= 200 && r.status < 300).length;
  const s4xx = all.filter(r => r.status >= 400 && r.status < 500).length;
  const s5xx = all.filter(r => r.status >= 500 && r.status < 600).length;
  const tout = all.filter(r => r.timedOut).length;
  const netErr = all.filter(r => r.status === 0 && !r.timedOut).length;
  const srvErr = all.filter(r => r.serverError).length;

  const latencies = all.map(r => r.latencyMs).sort((a, b) => a - b);
  const p50 = percentile(latencies, 50);
  const p95 = percentile(latencies, 95);
  const p99 = percentile(latencies, 99);
  const maxLatency = latencies[latencies.length - 1] ?? 0;

  const rps = Math.round(total / (elapsedMs / 1000));
  const successRate = total ? (s2xx / total) * 100 : 0;
  const errorRate = total ? (srvErr / total) * 100 : 0;
  const clientErrRate = total ? (s4xx / total) * 100 : 0;
  const timeoutRate = total ? (tout / total) * 100 : 0;

  const heapBefore = mBefore?.heapUsedMb ?? 0;
  const heapAfter = mAfter?.heapUsedMb ?? 0;
  const rssBefore = mBefore?.rssMb ?? 0;
  const rssAfter = mAfter?.rssMb ?? 0;
  const poolWaitingPeak = poolSamples.length > 0 ? Math.max(...poolSamples) : 0;

  const errTag = srvErr > 0 ? ` ⚡ ${srvErr} server err` : "";
  const toutTag = tout > 0 ? ` ⏱ ${tout} timeout` : "";
  console.log(`${total} req @ ${rps} RPS · P99 ${fmt(p99)}${errTag}${toutTag}`);

  return {
    id: cfg.id,
    name: cfg.name,
    vus: cfg.vus,
    durationMs: cfg.durationMs,
    elapsedMs,
    total,
    rps,
    p50,
    p95,
    p99,
    maxLatency,
    successRate,
    errorRate,
    clientErrRate,
    timeoutRate,
    status2xx: s2xx,
    status4xx: s4xx,
    status5xx: s5xx,
    networkErr: netErr,
    heapBefore,
    heapAfter,
    heapGrowth: Math.round((heapAfter - heapBefore) * 10) / 10,
    rssBefore,
    rssAfter,
    poolWaitingPeak,
    poolWaitingSamples: poolSamples,
  };
}

// ─── Report ───────────────────────────────────────────────────────────────────

function printReport(phases: PhaseStats[], baseline: PhaseStats): void {
  const W = 110;
  const line = "─".repeat(W);

  console.log("\n" + "═".repeat(W));
  console.log(" VentureForge — Load Test Results".padEnd(W));
  console.log("═".repeat(W));

  // ── Throughput & Latency table ─────────────────────────────────────────────
  console.log("\n Throughput & Latency\n");
  console.log(
    " ID    Name                    VUs    RPS   P50      P95      P99      Max      2xx    Err%   T/O%",
  );
  console.log(" " + line.slice(1));

  for (const p of phases) {
    const rpsTag = p.rps > baseline.rps * 1.1 ? "↑" : p.rps < baseline.rps * 0.9 ? "↓" : " ";
    console.log(
      [
        ` ${p.id.padEnd(5)}`,
        p.name.padEnd(23),
        String(p.vus).padStart(5),
        `${rpsTag}${String(p.rps).padStart(5)}`,
        fmt(p.p50).padStart(8),
        fmt(p.p95).padStart(8),
        fmt(p.p99).padStart(8),
        fmt(p.maxLatency).padStart(8),
        String(p.status2xx).padStart(6),
        pct(p.errorRate).padStart(6),
        pct(p.timeoutRate).padStart(6),
      ].join("  "),
    );
  }

  // ── Memory & Pool table ────────────────────────────────────────────────────
  console.log("\n\n Memory & DB Pool\n");
  console.log(
    " ID    Name                    Heap Before   Heap After   Heap Δ     RSS After   Pool Wait Peak",
  );
  console.log(" " + line.slice(1));

  for (const p of phases) {
    const leak = p.heapGrowth > 30 ? " ⚠ " : "   ";
    console.log(
      [
        ` ${p.id.padEnd(5)}`,
        p.name.padEnd(23),
        `${p.heapBefore.toFixed(1)} MB`.padStart(12),
        `${p.heapAfter.toFixed(1)} MB`.padStart(12),
        `${leak}${(p.heapGrowth >= 0 ? "+" : "") + p.heapGrowth.toFixed(1)} MB`.padStart(10),
        `${p.rssAfter.toFixed(1)} MB`.padStart(12),
        String(p.poolWaitingPeak || "0").padStart(15),
      ].join("  "),
    );
  }

  // ── Analysis ───────────────────────────────────────────────────────────────
  console.log("\n\n" + "─".repeat(W));
  console.log(" Analysis");
  console.log("─".repeat(W) + "\n");

  // 1. Throughput ceiling
  const peakRps = Math.max(...phases.map(p => p.rps));
  const peakPhase = phases.find(p => p.rps === peakRps)!;
  console.log(` Throughput ceiling : ${peakRps} RPS at ${peakPhase.vus} VUs (${peakPhase.name})`);
  const l10 = phases.find(p => p.id === "L10")!;
  const rpsRecovered = l10 && l10.rps >= baseline.rps * 0.9;
  console.log(
    ` Recovery           : ${rpsRecovered ? "✓ RPS returned to baseline after load dropped" : "✗ RPS did not recover to baseline — possible lingering saturation"}`,
  );

  // 2. Failure threshold
  const firstErr1 = phases.find(p => p.errorRate >= 1);
  const firstErr5 = phases.find(p => p.errorRate >= 5);
  const firstErr20 = phases.find(p => p.errorRate >= 20);
  console.log(
    ` Failure threshold  : ${firstErr1 ? `>1% errors at ${firstErr1.vus} VUs (${firstErr1.name})` : "never reached >1% error rate"}`,
  );
  if (firstErr5) console.log(`                      >5% errors at ${firstErr5.vus} VUs (${firstErr5.name})`);
  if (firstErr20) console.log(`                      >20% errors at ${firstErr20.vus} VUs (${firstErr20.name})`);

  // 3. Degradation mode
  const errorProgression = phases
    .filter(p => p.id !== "L10")
    .map(p => p.errorRate);
  let prevErr = 0;
  let maxJump = 0;
  let jumpAtPhase = "";
  for (let i = 0; i < phases.length - 1; i++) {
    const jump = (phases[i + 1]!.errorRate ?? 0) - (phases[i]!.errorRate ?? 0);
    if (jump > maxJump) {
      maxJump = jump;
      jumpAtPhase = phases[i + 1]!.name;
    }
    prevErr = phases[i]!.errorRate ?? 0;
  }
  void prevErr;
  const isCatastrophic = maxJump > 15;
  console.log(
    ` Degradation mode   : ${isCatastrophic ? `⚡ CATASTROPHIC — error rate spiked ${maxJump.toFixed(1)}pp at "${jumpAtPhase}"` : `✓ PREDICTABLE — error rate rose gradually (max single-phase jump: ${maxJump.toFixed(1)}pp)`}`,
  );
  void errorProgression;

  // 4. Memory leak check
  const baseHeap = baseline.heapAfter || baseline.heapBefore;
  const recoveryHeap = l10?.heapAfter ?? 0;
  const heapGrowthTotal = phases.reduce((acc, p) => acc + (p.heapGrowth > 0 ? p.heapGrowth : 0), 0);
  const heapLeak = recoveryHeap > baseHeap + 30;
  console.log(
    ` Memory leak        : ${heapLeak ? `⚠  POTENTIAL LEAK — heap ${recoveryHeap.toFixed(1)} MB after recovery vs ${baseHeap.toFixed(1)} MB baseline (+${(recoveryHeap - baseHeap).toFixed(1)} MB)` : `✓ NO LEAK — heap returned to ~baseline after recovery (cumulative growth during load: +${heapGrowthTotal.toFixed(1)} MB)`}`,
  );

  // 5. DB pool saturation
  const poolPressurePhases = phases.filter(p => p.poolWaitingPeak > 0);
  if (poolPressurePhases.length > 0) {
    const first = poolPressurePhases[0]!;
    const maxWaiting = Math.max(...poolPressurePhases.map(p => p.poolWaitingPeak));
    console.log(
      ` DB pool pressure   : ⚠  Pool queue first appeared at ${first.vus} VUs (${first.name}); peak queue depth: ${maxWaiting}`,
    );
  } else {
    console.log(" DB pool pressure   : ✓ No connection queue observed (all requests served without waiting)");
  }

  // 6. Latency growth (P99 vs baseline)
  console.log("\n P99 latency vs baseline:");
  for (const p of phases) {
    const mult = baseline.p99 > 0 ? p.p99 / baseline.p99 : 1;
    const bar = "█".repeat(Math.min(Math.round(mult * 2), 30));
    const tag = mult >= 10 ? " ⚡ BLOCKING?" : mult >= 5 ? " ⚠ severe" : mult >= 2 ? " △ elevated" : "";
    console.log(`   ${p.id.padEnd(4)} ${p.name.padEnd(22)} ${fmt(p.p99).padStart(8)}  ×${mult.toFixed(1).padStart(5)}  ${bar}${tag}`);
  }

  // 7. Bottleneck summary
  console.log("\n Bottlenecks identified:");
  const bottlenecks: string[] = [];

  const maxP99 = Math.max(...phases.map(p => p.p99));
  const worstLatencyPhase = phases.find(p => p.p99 === maxP99);
  if (maxP99 > 5000) {
    bottlenecks.push(
      `  • Blocking / queue buildup: P99 reached ${fmt(maxP99)} at ${worstLatencyPhase?.vus} VUs — requests are waiting in queue`,
    );
  }

  if (poolPressurePhases.length > 0) {
    bottlenecks.push(
      `  • DB connection pool (max=10): queue appeared at ${poolPressurePhases[0]!.vus} VUs; ` +
      `increase pool size or add read replicas for higher concurrency`,
    );
  }

  const totalTimeouts = phases.reduce((a, p) => a + (p.status5xx + p.networkErr), 0);
  if (totalTimeouts > 0) {
    bottlenecks.push(
      `  • Request timeout guard (25 s): ${totalTimeouts} requests hit the server-side timeout — ` +
      `DB queries or upstream calls are blocking the event loop`,
    );
  }

  const largePhase = phases.find(p => p.id === "L06");
  if (largePhase && largePhase.p99 > baseline.p99 * 3) {
    bottlenecks.push(
      `  • Large-payload serialization: P99 ${fmt(largePhase.p99)} vs baseline ${fmt(baseline.p99)} — ` +
      `8 KB bodies measurably slow JSON encode/decode`,
    );
  }

  if (heapGrowthTotal > 100) {
    bottlenecks.push(
      `  • Heap pressure: +${heapGrowthTotal.toFixed(0)} MB cumulative growth during load — GC is running hot`,
    );
  }

  if (bottlenecks.length === 0) {
    console.log("  • None significant — all phases completed within acceptable parameters");
  } else {
    console.log(bottlenecks.join("\n"));
  }

  console.log("\n" + "═".repeat(W) + "\n");
}

// ─── Main ─────────────────────────────────────────────────────────────────────

async function main(): Promise<void> {
  console.log("\n\n VentureForge — Progressive Load Test Suite \n");
  console.log(` API target  : ${API}`);
  console.log(` Pool max    : 20 connections`);
  console.log(` Client TO   : ${REQUEST_TIMEOUT_MS / 1000}s per request`);
  console.log(` Server TO   : 25s per request\n`);

  // ── Setup ──────────────────────────────────────────────────────────────────
  // Sessions embed user data as JSONB — no FK to users table required.
  console.log("Setup — inserting load test session…");
  const sessExpire = new Date(Date.now() + 4 * 60 * 60 * 1000).toISOString();
  const sessJson = JSON.stringify({
    user: { id: LOAD_USER, email: null, firstName: null, lastName: null, profileImageUrl: null },
    access_token: "load-test",
  }).replace(/'/g, "''");
  psql(`
    INSERT INTO sessions (sid, sess, expire)
    VALUES ('${LOAD_SID}', '${sessJson}'::jsonb, '${sessExpire}')
    ON CONFLICT (sid) DO UPDATE
      SET sess = EXCLUDED.sess,
          expire = EXCLUDED.expire;
  `);

  // Create a dedicated fixture venture (avoids interference with seed data)
  const ventureRes = await fetch(`${API}/ventures`, {
    method: "POST",
    headers: authHeaders(),
    body: JSON.stringify({
      name: "__load_fixture_venture__",
      description: "Fixture venture for load test — do not delete",
      stage: "ideation",
    }),
  });
  let fixtureVentureId = 1; // fallback to seed venture
  if (ventureRes.ok) {
    const body = await ventureRes.json() as { id?: number };
    if (body.id) {
      fixtureVentureId = body.id;
      setFixtureVentureId(fixtureVentureId);
    }
  }
  console.log(` Fixture venture ID : ${fixtureVentureId}\n`);

  // ── Verify metrics endpoint ────────────────────────────────────────────────
  const initMetrics = await getServerMetrics();
  if (!initMetrics) {
    console.warn("⚠  /api/healthz/metrics unavailable — heap/pool columns will show 0");
  } else {
    console.log(
      ` Server at start    : heap ${initMetrics.heapUsedMb} MB · pool ${initMetrics.poolTotal} total / ${initMetrics.poolIdle} idle · uptime ${initMetrics.uptime}s\n`,
    );
  }

  // ── Phase definitions ──────────────────────────────────────────────────────
  const phaseConfigs: PhaseConfig[] = [
    { id: "L01", name: "Baseline",          vus:   5, durationMs: 10_000, scenario: "mixed"      },
    { id: "L02", name: "Moderate Load",     vus:  20, durationMs: 12_000, scenario: "mixed"      },
    { id: "L03", name: "High Load",         vus:  50, durationMs: 12_000, scenario: "mixed"      },
    { id: "L04", name: "Extreme Load",      vus: 100, durationMs: 10_000, scenario: "mixed"      },
    { id: "L05", name: "Write-Heavy Burst", vus:  60, durationMs: 12_000, scenario: "writes"     },
    { id: "L06", name: "Large Payloads",    vus:  20, durationMs: 12_000, scenario: "largeWrites"},
    { id: "L07", name: "Read Flood",        vus: 100, durationMs: 10_000, scenario: "reads"      },
    { id: "L08", name: "Insert Flood",      vus: 150, durationMs: 10_000, scenario: "timeline"   },
    { id: "L09", name: "Sustained Mix",     vus:  30, durationMs: 20_000, scenario: "mixed"      },
    { id: "L10", name: "Recovery",          vus:   5, durationMs: 10_000, scenario: "mixed"      },
  ];

  console.log("Running phases:\n");
  const results: PhaseStats[] = [];

  for (let i = 0; i < phaseConfigs.length; i++) {
    const cfg = phaseConfigs[i]!;
    const stat = await runPhase(cfg);
    results.push(stat);

    // Cool-down between phases — gives the event loop, GC, and pool time to settle
    if (i < phaseConfigs.length - 1) {
      await new Promise(r => setTimeout(r, 2_000));
    }
  }

  // ── Report ─────────────────────────────────────────────────────────────────
  const baseline = results[0]!;
  printReport(results, baseline);

  // ── Cleanup ────────────────────────────────────────────────────────────────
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

main().catch(err => {
  console.error(err);
  process.exit(1);
});
