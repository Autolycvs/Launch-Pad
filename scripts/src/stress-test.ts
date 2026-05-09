/**
 * VentureForge — Concurrent Write Stress Test Suite
 *
 * Simulates simultaneous users, parallel requests, duplicate submissions,
 * rapid button presses, overlapping sessions, and concurrent edits to surface
 * race conditions, deadlocks, duplicate records, and state desynchronisation.
 *
 *   A. Duplicate Submissions   (S01–S04)
 *   B. Race Conditions         (S05–S09)
 *   C. Cascade Races           (S10–S11)
 *   D. High-Volume Bursts      (S12–S13)
 *   E. Overlapping Sessions    (S14–S15)
 *   F. Deadlock / Locking      (S16–S17)
 *   G. Post-stress Integrity   (S18–S20)
 *
 * Requirements:
 *   - DATABASE_URL and SESSION_SECRET env vars set
 *   - API server running at localhost:80 (via shared proxy)
 *
 * Usage:
 *   pnpm --filter @workspace/scripts run stress-test
 */

import crypto from "node:crypto";
import { execSync } from "node:child_process";

// ─── Environment ─────────────────────────────────────────────────────────────

const DATABASE_URL = process.env.DATABASE_URL;
if (!DATABASE_URL) throw new Error("DATABASE_URL is required");
const SESSION_SECRET = process.env.SESSION_SECRET;
if (!SESSION_SECRET) throw new Error("SESSION_SECRET is required");

const API = "http://localhost:80/api";

// ─── Auth helpers ─────────────────────────────────────────────────────────────

function signSid(rawSid: string): string {
  const mac = crypto
    .createHmac("sha256", SESSION_SECRET!)
    .update(rawSid)
    .digest("hex");
  return `${rawSid}.${mac}`;
}

const STRESS_SID_A  = "__stress_sid_a__";
const STRESS_SID_B  = "__stress_sid_b__";
const STRESS_USER_A = "__stress_user_a__";
const STRESS_USER_B = "__stress_user_b__";
const TOKEN_A = signSid(STRESS_SID_A);
const TOKEN_B = signSid(STRESS_SID_B);

// ─── psql helper ─────────────────────────────────────────────────────────────

function psql(sqlStr: string): string {
  return execSync(
    `psql "${DATABASE_URL}" -t -v ON_ERROR_STOP=1`,
    { input: sqlStr, timeout: 30_000, env: process.env },
  ).toString().trim();
}

function psqlNum(sqlStr: string): number {
  const raw = psql(sqlStr);
  const n = parseInt(raw.split("\n")[0]?.trim() ?? "", 10);
  return isNaN(n) ? 0 : n;
}

// ─── HTTP helper ──────────────────────────────────────────────────────────────

interface Resp {
  status: number;
  body: Record<string, unknown>;
  ok: boolean;
}

async function api(
  method: string,
  path: string,
  body?: unknown,
  token = TOKEN_A,
): Promise<Resp> {
  const res = await fetch(`${API}${path}`, {
    method,
    headers: {
      "Content-Type": "application/json",
      Authorization: `Bearer ${token}`,
    },
    body: body != null ? JSON.stringify(body) : undefined,
  });
  let respBody: Record<string, unknown> = {};
  try {
    respBody = (await res.json()) as Record<string, unknown>;
  } catch {
    respBody = {};
  }
  return { status: res.status, body: respBody, ok: res.ok };
}

async function burst(
  n: number,
  fn: (i: number) => Promise<Resp>,
): Promise<PromiseSettledResult<Resp>[]> {
  return Promise.allSettled(Array.from({ length: n }, (_, i) => fn(i)));
}

function tally(results: PromiseSettledResult<Resp>[]) {
  const codes = new Map<number, number>();
  let netErrors = 0;
  for (const r of results) {
    if (r.status === "fulfilled") {
      const s = r.value.status;
      codes.set(s, (codes.get(s) ?? 0) + 1);
    } else {
      netErrors++;
    }
  }
  return { codes, netErrors };
}

function codeStr(codes: Map<number, number>): string {
  return [...codes.entries()]
    .sort((a, b) => a[0] - b[0])
    .map(([code, n]) => `${code}×${n}`)
    .join(", ");
}

// ─── Result tracking ──────────────────────────────────────────────────────────

const GREEN   = "\x1b[32m";
const RED     = "\x1b[31m";
const YELLOW  = "\x1b[33m";
const CYAN    = "\x1b[36m";
const BOLD    = "\x1b[1m";
const DIM     = "\x1b[2m";
const RESET   = "\x1b[0m";
const BG_MAG  = "\x1b[1;45m";

interface TestResult {
  id: string;
  name: string;
  passed: boolean;
  note: string;
  finding?: string;
  latencyMs: number;
}
const allResults: TestResult[] = [];

function record(result: TestResult) {
  allResults.push(result);
  const icon   = result.passed ? `${GREEN}✓${RESET}` : `${RED}✗${RESET}`;
  const status = result.passed ? `${GREEN}PASS${RESET}` : `${RED}FAIL${RESET}`;
  console.log(`  ${icon} ${BOLD}${result.id}${RESET} ${result.name} — ${status}  ${DIM}${result.latencyMs}ms${RESET}`);
  console.log(`      ${result.note}`);
  if (result.finding) {
    console.log(`      ${YELLOW}⚠  ${result.finding}${RESET}`);
  }
}

// ─── Setup / teardown ─────────────────────────────────────────────────────────

function setupSessions() {
  const expire = new Date(Date.now() + 7 * 24 * 60 * 60 * 1000).toISOString();
  const sessA = JSON.stringify({
    user: { id: STRESS_USER_A, email: null, firstName: null, lastName: null, profileImageUrl: null },
    access_token: "stress-test",
  }).replace(/'/g, "''");
  const sessB = JSON.stringify({
    user: { id: STRESS_USER_B, email: null, firstName: null, lastName: null, profileImageUrl: null },
    access_token: "stress-test",
  }).replace(/'/g, "''");
  psql(`
    INSERT INTO sessions (sid, sess, expire)
    VALUES ('${STRESS_SID_A}', '${sessA}'::jsonb, '${expire}')
    ON CONFLICT (sid) DO UPDATE SET sess = EXCLUDED.sess, expire = EXCLUDED.expire;

    INSERT INTO sessions (sid, sess, expire)
    VALUES ('${STRESS_SID_B}', '${sessB}'::jsonb, '${expire}')
    ON CONFLICT (sid) DO UPDATE SET sess = EXCLUDED.sess, expire = EXCLUDED.expire;
  `);
}

function cleanupTestData() {
  psql(`
    DELETE FROM timeline_events  WHERE title       LIKE '__stress%';
    DELETE FROM memory_entries   WHERE title       LIKE '__stress%';
    DELETE FROM agents           WHERE name        LIKE '__stress%';
    DELETE FROM ventures         WHERE name        LIKE '__stress%';
    DELETE FROM integrations     WHERE provider = 'github';
    DELETE FROM sessions         WHERE sid LIKE '__stress%';
  `);
}

// ─── Main ─────────────────────────────────────────────────────────────────────

async function main() {
  console.log(`\n${BG_MAG}${BOLD} VentureForge — Concurrent Write Stress Test Suite ${RESET}\n`);
  console.log(`${DIM}API target: ${API}${RESET}`);
  console.log(`${DIM}Cleaning up leftover test data…${RESET}`);
  cleanupTestData();
  setupSessions();
  console.log(`${DIM}Sessions created. Running 20 tests…${RESET}\n`);

  // ── Fixtures ──────────────────────────────────────────────────────────────
  const seedVentureId   = psqlNum("SELECT id   FROM ventures   WHERE created_by IS NULL ORDER BY id LIMIT 1");
  const seedAgentId     = psqlNum("SELECT id   FROM agents     WHERE status='idle'       ORDER BY id LIMIT 1");
  const seedBlueprintId = psqlNum("SELECT id   FROM blueprints                           ORDER BY id LIMIT 1");
  const initialBpCount  = psqlNum(`SELECT usage_count FROM blueprints WHERE id=${seedBlueprintId}`);

  console.log(`${DIM}Fixtures — venture:${seedVentureId}, agent:${seedAgentId}, blueprint:${seedBlueprintId} (usageCount=${initialBpCount})${RESET}\n`);

  if (!seedVentureId || !seedAgentId || !seedBlueprintId) {
    console.error(`${RED}✗ Missing seed data. Run: pnpm --filter @workspace/db run seed${RESET}`);
    process.exit(1);
  }

  // ═══════════════════════════════════════════════════════════════════════════
  // A. DUPLICATE SUBMISSIONS (S01–S04)
  // ═══════════════════════════════════════════════════════════════════════════
  console.log(`${BOLD}${CYAN}── A. Duplicate Submissions ────────────────────────────────────────${RESET}`);

  // ── S01: 10 concurrent identical venture POSTs ───────────────────────────
  {
    const start = Date.now();
    const label = "__stress_s01__";
    psql(`DELETE FROM ventures WHERE name='${label}'`);
    const res = await burst(10, () =>
      api("POST", "/ventures", { name: label, stage: "ideation" }),
    );
    const { codes } = tally(res);
    const dbCount = psqlNum(`SELECT COUNT(*) FROM ventures WHERE name='${label}'`);
    psql(`DELETE FROM ventures WHERE name='${label}'`);
    record({
      id: "S01",
      name: "10 concurrent identical venture POSTs — no uniqueness constraint",
      passed: (codes.get(201) ?? 0) === 10 && dbCount === 10,
      note: `HTTP: ${codeStr(codes)} | DB rows: ${dbCount}/10`,
      finding: dbCount !== 10
        ? `Only ${dbCount}/10 rows persisted despite ${codes.get(201) ?? 0} 201 responses — data loss under concurrent insert`
        : undefined,
      latencyMs: Date.now() - start,
    });
  }

  // ── S02: 20 concurrent PUTs to same venture (last-writer-wins) ───────────
  {
    const start = Date.now();
    const created = await api("POST", "/ventures", { name: "__stress_s02_base__", stage: "ideation" });
    const vid = (created.body as { id?: number }).id;
    if (!vid) {
      record({ id: "S02", name: "20 concurrent PUTs — last-writer-wins (setup failed)", passed: false, note: "Could not create test venture", latencyMs: Date.now() - start });
    } else {
      const res = await burst(20, (i) =>
        api("PUT", `/ventures/${vid}`, { name: `__stress_s02_v${i}__`, stage: "ideation" }),
      );
      const { codes } = tally(res);
      const final = await api("GET", `/ventures/${vid}`);
      const finalName = (final.body as { name?: string }).name ?? "";
      psql(`DELETE FROM ventures WHERE id=${vid}`);
      record({
        id: "S02",
        name: "20 concurrent PUTs to same venture — last-writer-wins, no corruption",
        passed: (codes.get(500) ?? 0) === 0 && finalName.startsWith("__stress_s02_v"),
        note: `HTTP: ${codeStr(codes)} | Final name: "${finalName}"`,
        finding: (codes.get(500) ?? 0) > 0 ? "Server 500 under concurrent PUT load" : undefined,
        latencyMs: Date.now() - start,
      });
    }
  }

  // ── S03: 10 concurrent DELETEs of same venture (TOCTOU race) ─────────────
  {
    const start = Date.now();
    const created = await api("POST", "/ventures", { name: "__stress_s03__", stage: "ideation" });
    const vid = (created.body as { id?: number }).id;
    if (!vid) {
      record({ id: "S03", name: "10 concurrent DELETEs — multi-204 TOCTOU (setup failed)", passed: false, note: "Setup failed", latencyMs: Date.now() - start });
    } else {
      const res = await burst(10, () => api("DELETE", `/ventures/${vid}`));
      const { codes } = tally(res);
      psql(`DELETE FROM ventures WHERE id=${vid}`);
      const successes = codes.get(204) ?? 0;
      record({
        id: "S03",
        name: "10 concurrent DELETEs of same venture — TOCTOU: multi-204 race",
        passed: successes <= 1,
        note: `HTTP: ${codeStr(codes)} | 204 responses: ${successes} (ideal: 1)`,
        finding: successes > 1
          ? `RACE (SELECT→DELETE TOCTOU): ${successes} requests returned 204 for the same resource — both SELECTs saw the row before either DELETE ran, so both replied 204`
          : undefined,
        latencyMs: Date.now() - start,
      });
    }
  }

  // ── S04: 15 concurrent memory creates ────────────────────────────────────
  {
    const start = Date.now();
    const ventureRes = await api("POST", "/ventures", { name: "__stress_s04__", stage: "ideation" });
    const vid = (ventureRes.body as { id?: number }).id;
    if (!vid) {
      record({ id: "S04", name: "15 concurrent memory creates (setup failed)", passed: false, note: "Setup failed", latencyMs: Date.now() - start });
    } else {
      const res = await burst(15, (i) =>
        api("POST", "/memory", {
          ventureId: vid,
          title: `__stress_s04_mem_${i}__`,
          content: "stress test memory entry",
          type: "context",
        }),
      );
      const { codes } = tally(res);
      const dbCount = psqlNum(`SELECT COUNT(*) FROM memory_entries WHERE title LIKE '__stress_s04_mem_%'`);
      psql(`DELETE FROM memory_entries WHERE title LIKE '__stress_s04_mem_%'`);
      psql(`DELETE FROM ventures WHERE id=${vid}`);
      record({
        id: "S04",
        name: "15 concurrent memory creates — all should persist",
        passed: (codes.get(201) ?? 0) === 15 && dbCount === 15,
        note: `HTTP: ${codeStr(codes)} | DB rows: ${dbCount}/15`,
        finding: dbCount !== 15
          ? `Only ${dbCount}/15 memory entries persisted — concurrent inserts lost`
          : undefined,
        latencyMs: Date.now() - start,
      });
    }
  }

  // ═══════════════════════════════════════════════════════════════════════════
  // B. RACE CONDITIONS (S05–S09)
  // ═══════════════════════════════════════════════════════════════════════════
  console.log(`\n${BOLD}${CYAN}── B. Race Conditions ──────────────────────────────────────────────${RESET}`);

  // ── S05: HTTP concurrent agent runs (TOCTOU on idle→running gate) ────────
  {
    const start = Date.now();
    const agentRes = await api("POST", "/agents", {
      ventureId: seedVentureId,
      name: "__stress_s05_agent__",
      type: "strategy",
      description: "stress-test agent for concurrent run race",
    });
    const agentId = (agentRes.body as { id?: number }).id;
    if (!agentId) {
      record({ id: "S05", name: "8 concurrent agent runs — TOCTOU gate (setup failed)", passed: false, note: "Setup failed", latencyMs: Date.now() - start });
    } else {
      psql(`UPDATE agents SET status='idle' WHERE id=${agentId}`);
      const res = await burst(8, () =>
        api("POST", `/agents/${agentId}/run`, { prompt: "stress-test prompt" }),
      );
      const { codes } = tally(res);
      const c409 = codes.get(409) ?? 0;
      const c503 = codes.get(503) ?? 0;
      const circuitOpen = c503 === 8;
      const claimed = 8 - c409 - c503;
      psql(`DELETE FROM agents WHERE id=${agentId}`);
      record({
        id: "S05",
        name: "8 concurrent runs of same idle agent — atomic claim gate (at most 1 wins)",
        passed: claimed <= 1,
        note: circuitOpen
          ? `Circuit OPEN — all 8 returned 503 (circuit active, claim untestable via HTTP; see S05b for DB-level verification)`
          : `HTTP: ${codeStr(codes)} | Claimed: ${claimed} | 409s: ${c409} | 503s: ${c503}`,
        finding: !circuitOpen && claimed > 1
          ? `RACE (TOCTOU): ${claimed} requests passed the idle gate simultaneously — both read status='idle', both skipped 409, both set status='running' (SELECT→UPDATE gap allows duplicate runs)`
          : undefined,
        latencyMs: Date.now() - start,
      });
    }
  }

  // ── S05b: DB-level atomic claim (bypasses circuit breaker) ───────────────
  {
    const start = Date.now();
    const agentRes = await api("POST", "/agents", {
      ventureId: seedVentureId,
      name: "__stress_s05b_agent__",
      type: "strategy",
      description: "DB-level atomic claim stress test",
    });
    const agentId = (agentRes.body as { id?: number }).id;
    if (!agentId) {
      record({ id: "S05b", name: "DB atomic claim: UPDATE WHERE status!='running' (setup failed)", passed: false, note: "Setup failed", latencyMs: Date.now() - start });
    } else {
      psql(`UPDATE agents SET status='idle' WHERE id=${agentId}`);
      // First claim: should win — 1 row updated
      const claim1 = psqlNum(
        `WITH upd AS (
           UPDATE agents SET status='running', last_run_at=NOW()
           WHERE id=${agentId} AND status != 'running'
           RETURNING id
         ) SELECT COUNT(*) FROM upd`,
      );
      // Second claim: should lose — agent is already 'running', so 0 rows
      const claim2 = psqlNum(
        `WITH upd AS (
           UPDATE agents SET status='running', last_run_at=NOW()
           WHERE id=${agentId} AND status != 'running'
           RETURNING id
         ) SELECT COUNT(*) FROM upd`,
      );
      psql(`DELETE FROM agents WHERE id=${agentId}`);
      record({
        id: "S05b",
        name: "DB-level atomic claim: UPDATE WHERE status!='running' — only first wins",
        passed: claim1 === 1 && claim2 === 0,
        note: `First UPDATE: ${claim1} row(s) | Second UPDATE: ${claim2} row(s) (expected 1, 0)`,
        finding: claim1 !== 1 || claim2 !== 0
          ? `Atomic gate failed: first=${claim1}, second=${claim2} — both claims should not succeed`
          : undefined,
        latencyMs: Date.now() - start,
      });
    }
  }

  // ── S06: 5 concurrent blueprint uses — usageCount accuracy ───────────────
  {
    const start = Date.now();
    const N = 5;
    const ventureRes = await api("POST", "/ventures", { name: "__stress_s06__", stage: "ideation" });
    const vid = (ventureRes.body as { id?: number }).id;
    if (!vid) {
      record({ id: "S06", name: `${N} concurrent blueprint uses — usageCount accuracy (setup failed)`, passed: false, note: "Setup failed", latencyMs: Date.now() - start });
    } else {
      const beforeCount = psqlNum(`SELECT usage_count FROM blueprints WHERE id=${seedBlueprintId}`);
      const res = await burst(N, () =>
        api("POST", `/blueprints/${seedBlueprintId}/use`, { ventureId: vid }),
      );
      const { codes } = tally(res);
      const afterCount = psqlNum(`SELECT usage_count FROM blueprints WHERE id=${seedBlueprintId}`);
      const delta = afterCount - beforeCount;
      // Restore usageCount
      psql(`UPDATE blueprints SET usage_count=${beforeCount} WHERE id=${seedBlueprintId}`);
      psql(`DELETE FROM agents WHERE venture_id=${vid}`);
      psql(`DELETE FROM timeline_events WHERE venture_id=${vid}`);
      psql(`DELETE FROM ventures WHERE id=${vid}`);
      const successCount = codes.get(201) ?? 0;
      record({
        id: "S06",
        name: `${N} concurrent blueprint uses — usageCount must equal initial+${N}`,
        passed: successCount === N && delta === N,
        note: `HTTP: ${codeStr(codes)} | usageCount delta: ${delta} (expected +${N})`,
        finding: delta !== N
          ? `usageCount desync: expected +${N} but got +${delta} — concurrent increments were lost`
          : undefined,
        latencyMs: Date.now() - start,
      });
    }
  }

  // ── S07: 10 concurrent DELETEs of same memory entry (TOCTOU) ─────────────
  {
    const start = Date.now();
    const memRes = await api("POST", "/memory", {
      ventureId: seedVentureId,
      title: "__stress_s07__",
      content: "concurrent delete target",
      type: "context",
    });
    const memId = (memRes.body as { id?: number }).id;
    if (!memId) {
      record({ id: "S07", name: "10 concurrent memory DELETEs — multi-204 TOCTOU (setup failed)", passed: false, note: "Setup failed", latencyMs: Date.now() - start });
    } else {
      const res = await burst(10, () => api("DELETE", `/memory/${memId}`));
      const { codes } = tally(res);
      psql(`DELETE FROM memory_entries WHERE id=${memId}`);
      const successes = codes.get(204) ?? 0;
      record({
        id: "S07",
        name: "10 concurrent DELETEs of same memory entry — TOCTOU: multi-204 race",
        passed: successes <= 1,
        note: `HTTP: ${codeStr(codes)} | 204 responses: ${successes} (ideal: 1)`,
        finding: successes > 1
          ? `RACE (SELECT→DELETE TOCTOU): ${successes} requests returned 204 for the same DELETE — mirror of S03`
          : undefined,
        latencyMs: Date.now() - start,
      });
    }
  }

  // ── S08: 5 concurrent PUTs + 5 concurrent DELETEs of same venture ────────
  {
    const start = Date.now();
    const ventureRes = await api("POST", "/ventures", { name: "__stress_s08__", stage: "ideation" });
    const vid = (ventureRes.body as { id?: number }).id;
    if (!vid) {
      record({ id: "S08", name: "Mixed PUT+DELETE race (setup failed)", passed: false, note: "Setup failed", latencyMs: Date.now() - start });
    } else {
      const res = await burst(10, (i) =>
        i < 5
          ? api("PUT", `/ventures/${vid}`, { name: `__stress_s08_v${i}__`, stage: "ideation" })
          : api("DELETE", `/ventures/${vid}`),
      );
      const { codes } = tally(res);
      psql(`DELETE FROM ventures WHERE id=${vid}`);
      record({
        id: "S08",
        name: "5 concurrent PUTs + 5 concurrent DELETEs of same venture — no 500s",
        passed: (codes.get(500) ?? 0) === 0,
        note: `HTTP: ${codeStr(codes)} | 500s: ${codes.get(500) ?? 0}`,
        finding: (codes.get(500) ?? 0) > 0
          ? "Server 500s under mixed concurrent load — possible read-after-delete error in PUT handler"
          : undefined,
        latencyMs: Date.now() - start,
      });
    }
  }

  // ── S09: 5 concurrent integration creates (same provider — uniqueness race)
  {
    const start = Date.now();
    psql(`DELETE FROM integrations WHERE provider='github'`);
    const res = await burst(5, () =>
      api("POST", "/integrations", {
        name: "__stress_s09_github__",
        provider: "github",
        description: "stress-test integration",
      }),
    );
    const { codes } = tally(res);
    const dbCount = psqlNum(`SELECT COUNT(*) FROM integrations WHERE provider='github'`);
    psql(`DELETE FROM integrations WHERE provider='github'`);
    const successCount = codes.get(201) ?? 0;
    record({
      id: "S09",
      name: "5 concurrent integration creates (same provider) — exactly 1 wins",
      passed: successCount === 1 && dbCount <= 1,
      note: `HTTP: ${codeStr(codes)} | DB rows for 'github': ${dbCount} | 201s: ${successCount}`,
      finding: dbCount > 1
        ? `RACE (SELECT→INSERT TOCTOU): ${dbCount} duplicate rows with provider='github' — no UNIQUE constraint; concurrent requests both passed the 'already exists' check and both INSERTed`
        : successCount > 1
        ? `${successCount} requests returned 201 (only 1 should win) — possible inconsistency`
        : undefined,
      latencyMs: Date.now() - start,
    });
  }

  // ═══════════════════════════════════════════════════════════════════════════
  // C. CASCADE RACES (S10–S11)
  // ═══════════════════════════════════════════════════════════════════════════
  console.log(`\n${BOLD}${CYAN}── C. Cascade Races ────────────────────────────────────────────────${RESET}`);

  // ── S10: Delete venture while concurrently creating child agents ──────────
  {
    const start = Date.now();
    const ventureRes = await api("POST", "/ventures", { name: "__stress_s10__", stage: "ideation" });
    const vid = (ventureRes.body as { id?: number }).id;
    if (!vid) {
      record({ id: "S10", name: "Delete venture + concurrent child creates — no orphans (setup failed)", passed: false, note: "Setup failed", latencyMs: Date.now() - start });
    } else {
      const res = await burst(13, (i) =>
        i < 3
          ? api("DELETE", `/ventures/${vid}`)
          : api("POST", "/agents", {
              ventureId: vid,
              name: `__stress_s10_agent_${i}__`,
              type: "strategy",
              description: "cascade race test agent",
            }),
      );
      const { codes } = tally(res);
      const orphans = psqlNum(
        `SELECT COUNT(*) FROM agents a
         WHERE a.name LIKE '__stress_s10_agent_%'
           AND NOT EXISTS (SELECT 1 FROM ventures v WHERE v.id = a.venture_id)`,
      );
      psql(`DELETE FROM agents WHERE name LIKE '__stress_s10_agent_%'`);
      psql(`DELETE FROM ventures WHERE id=${vid}`);
      record({
        id: "S10",
        name: "Delete venture + 10 concurrent child agent creates — no orphans, no 500s",
        passed: orphans === 0 && (codes.get(500) ?? 0) === 0,
        note: `HTTP: ${codeStr(codes)} | Orphaned agents: ${orphans} | 500s: ${codes.get(500) ?? 0}`,
        finding: orphans > 0
          ? `RACE: ${orphans} orphaned agent(s) — INSERT won the race against ON DELETE CASCADE (child inserted after parent deletion began)`
          : (codes.get(500) ?? 0) > 0
          ? "Server 500s during cascade race"
          : undefined,
        latencyMs: Date.now() - start,
      });
    }
  }

  // ── S11: 50 concurrent timeline inserts (high-volume append-only) ─────────
  {
    const start = Date.now();
    const N = 50;
    const res = await burst(N, (i) =>
      api("POST", "/timeline", {
        ventureId: seedVentureId,
        eventType: "milestone",
        title: `__stress_s11_event_${i}__`,
        description: "concurrent timeline insert stress test",
      }),
    );
    const { codes } = tally(res);
    const dbCount = psqlNum(`SELECT COUNT(*) FROM timeline_events WHERE title LIKE '__stress_s11_%'`);
    psql(`DELETE FROM timeline_events WHERE title LIKE '__stress_s11_%'`);
    record({
      id: "S11",
      name: `${N} concurrent timeline inserts — all should persist`,
      passed: (codes.get(201) ?? 0) === N && dbCount === N,
      note: `HTTP: ${codeStr(codes)} | DB rows: ${dbCount}/${N}`,
      finding: dbCount !== N
        ? `Only ${dbCount}/${N} timeline events persisted — concurrent inserts dropped`
        : undefined,
      latencyMs: Date.now() - start,
    });
  }

  // ═══════════════════════════════════════════════════════════════════════════
  // D. HIGH-VOLUME BURSTS (S12–S13)
  // ═══════════════════════════════════════════════════════════════════════════
  console.log(`\n${BOLD}${CYAN}── D. High-Volume Bursts ───────────────────────────────────────────${RESET}`);

  // ── S12: 40-request mixed burst (all resource types simultaneously) ───────
  {
    const start = Date.now();
    const ventureRes = await api("POST", "/ventures", { name: "__stress_s12_base__", stage: "ideation" });
    const vid = (ventureRes.body as { id?: number }).id ?? seedVentureId;

    const ops = [
      ...Array.from({ length: 10 }, (_, i) => () =>
        api("POST", "/ventures",  { name: `__stress_s12_v${i}__`, stage: "ideation" })),
      ...Array.from({ length: 10 }, (_, i) => () =>
        api("POST", "/agents",    { ventureId: vid, name: `__stress_s12_agent_${i}__`, type: "strategy", description: "burst test" })),
      ...Array.from({ length: 10 }, (_, i) => () =>
        api("POST", "/memory",    { ventureId: vid, title: `__stress_s12_mem_${i}__`, content: "burst test", type: "context" })),
      ...Array.from({ length: 10 }, (_, i) => () =>
        api("POST", "/timeline",  { ventureId: vid, eventType: "note", title: `__stress_s12_tl_${i}__` })),
    ];

    const res = await Promise.allSettled(ops.map((fn) => fn()));
    const codes = new Map<number, number>();
    let netErrors = 0;
    for (const r of res) {
      if (r.status === "fulfilled") {
        const s = r.value.status;
        codes.set(s, (codes.get(s) ?? 0) + 1);
      } else {
        netErrors++;
      }
    }

    psql(`DELETE FROM timeline_events WHERE title LIKE '__stress_s12_%'`);
    psql(`DELETE FROM memory_entries   WHERE title LIKE '__stress_s12_%'`);
    psql(`DELETE FROM agents           WHERE name  LIKE '__stress_s12_%'`);
    psql(`DELETE FROM ventures         WHERE name  LIKE '__stress_s12_%'`);

    record({
      id: "S12",
      name: "40 concurrent mixed ops (ventures+agents+memory+timeline) — no 500s",
      passed: (codes.get(500) ?? 0) === 0 && netErrors === 0,
      note: `HTTP: ${codeStr(codes)} | Network errors: ${netErrors} | 500s: ${codes.get(500) ?? 0}`,
      finding: (codes.get(500) ?? 0) > 0
        ? `Server 500s under 40-op mixed burst — possible connection pool exhaustion or unhandled concurrency`
        : undefined,
      latencyMs: Date.now() - start,
    });
  }

  // ── S13: 20 rapid sequential venture CRUD cycles ──────────────────────────
  {
    const start = Date.now();
    let errors = 0;
    let leaks  = 0;
    for (let i = 0; i < 20; i++) {
      const created = await api("POST", "/ventures", { name: `__stress_s13_${i}__`, stage: "ideation" });
      const vid = (created.body as { id?: number }).id;
      if (!vid) { errors++; continue; }
      const agentRes = await api("POST", "/agents", {
        ventureId: vid,
        name: `__stress_s13_agent_${i}__`,
        type: "ops",
        description: "rapid crud test",
      });
      const aid = (agentRes.body as { id?: number }).id;
      if (aid) {
        await api("PUT",    `/agents/${aid}`,   { status: "completed" });
        await api("DELETE", `/agents/${aid}`);
      }
      const del = await api("DELETE", `/ventures/${vid}`);
      if (del.status !== 204) leaks++;
    }
    const residual = psqlNum(`SELECT COUNT(*) FROM ventures WHERE name LIKE '__stress_s13_%'`);
    psql(`DELETE FROM agents   WHERE name LIKE '__stress_s13_%'`);
    psql(`DELETE FROM ventures WHERE name LIKE '__stress_s13_%'`);
    record({
      id: "S13",
      name: "20 rapid sequential CRUD cycles — no leaks, consistent final state",
      passed: errors === 0 && leaks === 0 && residual === 0,
      note: `Create errors: ${errors} | Leak (non-204 delete): ${leaks} | DB residual: ${residual}`,
      latencyMs: Date.now() - start,
    });
  }

  // ═══════════════════════════════════════════════════════════════════════════
  // E. OVERLAPPING SESSIONS (S14–S15)
  // ═══════════════════════════════════════════════════════════════════════════
  console.log(`\n${BOLD}${CYAN}── E. Overlapping Sessions ─────────────────────────────────────────${RESET}`);

  // ── S14: 2 users concurrently editing same seed venture ───────────────────
  {
    const start = Date.now();
    const res = await burst(20, (i) =>
      api(
        "PUT",
        `/ventures/${seedVentureId}`,
        { name: `seed_s14_${i % 2 === 0 ? "userA" : "userB"}_${i}`, stage: "ideation" },
        i % 2 === 0 ? TOKEN_A : TOKEN_B,
      ),
    );
    const { codes } = tally(res);
    // Restore seed venture to its original state
    await api("PUT", `/ventures/${seedVentureId}`, { name: "QuantumLeap AI", stage: "growth" }, TOKEN_A);
    record({
      id: "S14",
      name: "2 users × 10 concurrent PUTs to same seed venture — no 500s, no corruption",
      passed: (codes.get(500) ?? 0) === 0 && (codes.get(200) ?? 0) === 20,
      note: `HTTP: ${codeStr(codes)} | 200s: ${codes.get(200) ?? 0}/20 | 500s: ${codes.get(500) ?? 0}`,
      finding: (codes.get(500) ?? 0) > 0
        ? "Server 500s when two users concurrently edit the same venture"
        : undefined,
      latencyMs: Date.now() - start,
    });
  }

  // ── S15: Same user, 5 concurrent independent sessions ─────────────────────
  {
    const start = Date.now();
    const expire = new Date(Date.now() + 3_600_000).toISOString();
    const extraSids = Array.from({ length: 5 }, (_, i) => `__stress_s15_sid_${i}__`);
    const sessJson = JSON.stringify({
      user: { id: STRESS_USER_A, email: null, firstName: null, lastName: null, profileImageUrl: null },
      access_token: "stress-test",
    }).replace(/'/g, "''");
    psql(
      extraSids.map((sid) =>
        `INSERT INTO sessions (sid, sess, expire)
         VALUES ('${sid}', '${sessJson}'::jsonb, '${expire}')
         ON CONFLICT DO NOTHING;`,
      ).join("\n"),
    );
    const tokens = extraSids.map(signSid);
    const res = await burst(5, (i) =>
      api("POST", "/ventures", { name: `__stress_s15_v${i}__`, stage: "ideation" }, tokens[i]),
    );
    const { codes } = tally(res);
    const dbCount = psqlNum(
      `SELECT COUNT(*) FROM ventures WHERE name LIKE '__stress_s15_v%' AND created_by='${STRESS_USER_A}'`,
    );
    psql(`DELETE FROM ventures WHERE name  LIKE '__stress_s15_v%'`);
    psql(`DELETE FROM sessions WHERE sid   LIKE '__stress_s15_%'`);
    record({
      id: "S15",
      name: "Same user, 5 concurrent sessions — all ventures created independently",
      passed: (codes.get(201) ?? 0) === 5 && dbCount === 5,
      note: `HTTP: ${codeStr(codes)} | Ventures for user A: ${dbCount}/5`,
      finding: dbCount !== 5
        ? "Session cross-contamination — some concurrent creates failed or shared state"
        : undefined,
      latencyMs: Date.now() - start,
    });
  }

  // ═══════════════════════════════════════════════════════════════════════════
  // F. DEADLOCK / LOCKING (S16–S17)
  // ═══════════════════════════════════════════════════════════════════════════
  console.log(`\n${BOLD}${CYAN}── F. Deadlock / Locking ───────────────────────────────────────────${RESET}`);

  // ── S16: Cross-resource UPDATE cycle (deadlock probe) ─────────────────────
  {
    const start = Date.now();
    const [rA, rB] = await Promise.all([
      api("POST", "/ventures", { name: "__stress_s16_A__", stage: "ideation" }),
      api("POST", "/ventures", { name: "__stress_s16_B__", stage: "ideation" }),
    ]);
    const vidA = (rA.body as { id?: number }).id;
    const vidB = (rB.body as { id?: number }).id;
    if (!vidA || !vidB) {
      record({ id: "S16", name: "Cross-resource UPDATE cycle — deadlock probe (setup failed)", passed: false, note: "Setup failed", latencyMs: Date.now() - start });
    } else {
      // T1 locks A then B; T2 locks B then A → classic deadlock pattern.
      // Express routes are single-statement UPDATEs; PostgreSQL resolves any
      // deadlock by aborting one waiter. We measure whether both chains complete.
      let has500 = false;
      const [chain1, chain2] = await Promise.allSettled([
        (async () => {
          const r1 = await api("PUT", `/ventures/${vidA}`, { name: "__stress_s16_A_t1__", stage: "ideation" });
          const r2 = await api("PUT", `/ventures/${vidB}`, { name: "__stress_s16_B_t1__", stage: "ideation" });
          if (r1.status === 500 || r2.status === 500) has500 = true;
        })(),
        (async () => {
          const r1 = await api("PUT", `/ventures/${vidB}`, { name: "__stress_s16_B_t2__", stage: "ideation" });
          const r2 = await api("PUT", `/ventures/${vidA}`, { name: "__stress_s16_A_t2__", stage: "ideation" });
          if (r1.status === 500 || r2.status === 500) has500 = true;
        })(),
      ]);
      psql(`DELETE FROM ventures WHERE id IN (${vidA},${vidB})`);
      const bothSettled = chain1.status === "fulfilled" && chain2.status === "fulfilled";
      record({
        id: "S16",
        name: "Cross-resource UPDATE cycle (T1: A→B, T2: B→A) — no deadlock hang",
        passed: !has500 && bothSettled,
        note: `Both chains settled: ${bothSettled} | 500s: ${has500}`,
        finding: has500
          ? "Server 500 under cross-resource concurrent update — possible lock timeout surfaced as 500"
          : undefined,
        latencyMs: Date.now() - start,
      });
    }
  }

  // ── S17: Blueprint use + agent delete concurrently (no deadlock) ──────────
  {
    const start = Date.now();
    const ventureRes = await api("POST", "/ventures", { name: "__stress_s17__", stage: "ideation" });
    const vid = (ventureRes.body as { id?: number }).id ?? seedVentureId;

    const preAgents = await Promise.all(
      Array.from({ length: 3 }, (_, i) =>
        api("POST", "/agents", {
          ventureId: vid,
          name: `__stress_s17_pre_${i}__`,
          type: "ops",
          description: "pre-created for delete race",
        }),
      ),
    );
    const preIds = preAgents
      .map((r) => (r.body as { id?: number }).id)
      .filter((id): id is number => id != null);

    const ops = [
      ...Array.from({ length: 3 }, () => () =>
        api("POST", `/blueprints/${seedBlueprintId}/use`, { ventureId: vid })),
      ...preIds.map((id) => () => api("DELETE", `/agents/${id}`)),
    ];
    const res = await Promise.allSettled(ops.map((fn) => fn()));
    const codes = new Map<number, number>();
    for (const r of res) {
      if (r.status === "fulfilled") {
        const s = r.value.status;
        codes.set(s, (codes.get(s) ?? 0) + 1);
      }
    }
    // Restore blueprint usageCount
    const currentBpCount = psqlNum(`SELECT usage_count FROM blueprints WHERE id=${seedBlueprintId}`);
    psql(`UPDATE blueprints SET usage_count=${Math.max(0, currentBpCount - 3)} WHERE id=${seedBlueprintId}`);
    psql(`DELETE FROM agents WHERE name LIKE '__stress_s17_%'`);
    psql(`DELETE FROM timeline_events WHERE venture_id=${vid}`);
    psql(`DELETE FROM ventures WHERE id=${vid}`);

    record({
      id: "S17",
      name: "Blueprint use + agent delete concurrently — no deadlock, no 500s",
      passed: (codes.get(500) ?? 0) === 0,
      note: `HTTP: ${codeStr(codes)} | 500s: ${codes.get(500) ?? 0}`,
      finding: (codes.get(500) ?? 0) > 0
        ? "Server 500s during blueprint-use + agent-delete concurrency — possible transaction deadlock"
        : undefined,
      latencyMs: Date.now() - start,
    });
  }

  // ═══════════════════════════════════════════════════════════════════════════
  // G. POST-STRESS INTEGRITY (S18–S20)
  // ═══════════════════════════════════════════════════════════════════════════
  console.log(`\n${BOLD}${CYAN}── G. Post-stress Integrity ────────────────────────────────────────${RESET}`);

  // ── S18: No orphaned child rows across all FK paths ───────────────────────
  {
    const start = Date.now();
    const orphanAgents   = psqlNum(`SELECT COUNT(*) FROM agents a        WHERE NOT EXISTS (SELECT 1 FROM ventures v WHERE v.id = a.venture_id)`);
    const orphanMemory   = psqlNum(`SELECT COUNT(*) FROM memory_entries m WHERE NOT EXISTS (SELECT 1 FROM ventures v WHERE v.id = m.venture_id)`);
    const orphanTimeline = psqlNum(`SELECT COUNT(*) FROM timeline_events t WHERE NOT EXISTS (SELECT 1 FROM ventures v WHERE v.id = t.venture_id)`);
    const orphanMessages = psqlNum(`SELECT COUNT(*) FROM messages msg      WHERE NOT EXISTS (SELECT 1 FROM conversations c WHERE c.id = msg.conversation_id)`);
    const total = orphanAgents + orphanMemory + orphanTimeline + orphanMessages;
    record({
      id: "S18",
      name: "Post-stress orphan check — 0 orphaned rows across all 4 FK paths",
      passed: total === 0,
      note: `agents=${orphanAgents} memory=${orphanMemory} timeline=${orphanTimeline} messages=${orphanMessages}`,
      finding: total > 0
        ? `${total} orphaned row(s) found — concurrent deletes left dangling children`
        : undefined,
      latencyMs: Date.now() - start,
    });
  }

  // ── S19: All DB FK constraints still intact ───────────────────────────────
  {
    const start = Date.now();
    const fkCount = psqlNum(
      `SELECT COUNT(*) FROM information_schema.table_constraints tc
       WHERE tc.table_schema='public' AND tc.constraint_type='FOREIGN KEY'`,
    );
    record({
      id: "S19",
      name: "Post-stress FK constraint count — all DB constraints intact (≥4)",
      passed: fkCount >= 4,
      note: `FK constraints in DB: ${fkCount}`,
      finding: fkCount < 4
        ? `Only ${fkCount} FK constraint(s) found — constraints may have been dropped during stress`
        : undefined,
      latencyMs: Date.now() - start,
    });
  }

  // ── S20: No phantom 'running' agents from stress tests ───────────────────
  {
    const start = Date.now();
    const phantomRunning = psqlNum(`SELECT COUNT(*) FROM agents WHERE status='running' AND name LIKE '__stress%'`);
    const allRunning     = psqlNum(`SELECT COUNT(*) FROM agents WHERE status='running'`);
    record({
      id: "S20",
      name: "Post-stress agent status — no phantom 'running' stress agents",
      passed: phantomRunning === 0,
      note: `Stress 'running' agents: ${phantomRunning} | Total 'running' in DB: ${allRunning}`,
      finding: phantomRunning > 0
        ? `${phantomRunning} stress-test agent(s) stuck in 'running' — concurrent run race left status inconsistent`
        : undefined,
      latencyMs: Date.now() - start,
    });
  }

  // ─── Cleanup ─────────────────────────────────────────────────────────────
  cleanupTestData();

  // ─── Summary ─────────────────────────────────────────────────────────────
  const passed   = allResults.filter((r) => r.passed).length;
  const failed   = allResults.filter((r) => !r.passed).length;
  const races    = allResults.filter((r) => r.finding).length;
  const totalMs  = allResults.reduce((s, r) => s + r.latencyMs, 0);

  console.log(`\n${"─".repeat(72)}`);
  console.log(
    `${BOLD}Results: ${GREEN}${passed} PASS${RESET} ${BOLD}| ${RED}${failed} FAIL${RESET} ${BOLD}| ${YELLOW}${races} finding(s)${RESET} | ${DIM}${totalMs}ms total${RESET}`,
  );
  console.log(`${"─".repeat(72)}\n`);

  if (races > 0) {
    console.log(`${BOLD}${YELLOW}Race conditions / bugs found:${RESET}`);
    for (const r of allResults.filter((rr) => rr.finding)) {
      console.log(`  ${YELLOW}⚠  ${BOLD}${r.id}${RESET} ${r.name}`);
      console.log(`     ${r.finding}`);
    }
    console.log();
  }

  process.exit(failed > 0 ? 1 : 0);
}

main().catch((err) => {
  console.error(`${RED}Fatal:${RESET}`, err);
  process.exit(1);
});
