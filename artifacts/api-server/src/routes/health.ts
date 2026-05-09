import { Router, type IRouter } from "express";
import { readdirSync }          from "node:fs";
import { performance }          from "node:perf_hooks";
import { HealthCheckResponse }  from "@workspace/api-zod";
import { pool }                 from "@workspace/db";
import {
  getInFlight,
  getActiveSse,
  incActiveSse,
  decActiveSse,
} from "../lib/server-state";

const router: IRouter = Router();

// ─── Event-Loop Lag Monitor ───────────────────────────────────────────────────
//
// Measures the delay between scheduling a setImmediate callback and its
// execution — a proxy for event-loop lag in milliseconds.
// Under CPU or I/O pressure the callback is pushed to the back of the microtask
// queue; the gap grows proportionally to how congested the loop is.
//
// Rolling 1 200-sample window (≈ 2 minutes at 100 ms cadence).

let _elLagCurrentMs = 0;
const _elLagWindow: number[] = [];

(function measureElLag(): void {
  const start = process.hrtime.bigint();
  setImmediate(() => {
    _elLagCurrentMs = Number(process.hrtime.bigint() - start) / 1_000_000;
    _elLagWindow.push(_elLagCurrentMs);
    if (_elLagWindow.length > 1_200) _elLagWindow.shift();
    setTimeout(measureElLag, 100);
  });
})();

function _elLagP99(): number {
  if (!_elLagWindow.length) return 0;
  const s = [..._elLagWindow].sort((a, b) => a - b);
  const v = s[Math.min(Math.floor(s.length * 0.99), s.length - 1)]!;
  return Math.round(v * 100) / 100;
}

// ─── Event-Loop Utilization ───────────────────────────────────────────────────
//
// Delta ELU measured since the last /metrics call (not since process start).
// 0.0 = loop always idle; 1.0 = loop never idle (fully saturated).

let _eluRef = performance.eventLoopUtilization();

// ─── File Descriptor Counter ──────────────────────────────────────────────────
//
// Reads /proc/self/fd on Linux.  One entry per open FD: sockets, files, pipes.
// Returns -1 on non-Linux or permission error.

function countOpenFDs(): number {
  try { return readdirSync("/proc/self/fd").length; }
  catch { return -1; }
}

// ─── Routes ───────────────────────────────────────────────────────────────────

/**
 * Liveness + readiness probe.
 * Returns 200 only when the server can reach the database.
 */
router.get("/healthz", async (_req, res) => {
  try {
    await pool.query("SELECT 1");
    res.json(HealthCheckResponse.parse({ status: "ok" }));
  } catch {
    res.status(503).json({ status: "error", detail: "Database unreachable" });
  }
});

/**
 * Internal observability endpoint — not in the OpenAPI spec.
 *
 * Exposes:
 *   memory      — V8 heap, RSS, external, arrayBuffers
 *   eventLoop   — lag (current + P99) and utilization fraction
 *   dbPool      — pg pool total / idle / waiting
 *   process     — open FD count, in-flight requests, active SSE connections
 *   uptime      — seconds since process start
 *
 * Not behind requireAuth: the data is operational (no user data) and callers
 * are internal tooling on the same network.
 */
router.get("/healthz/metrics", (_req, res) => {
  const mem = process.memoryUsage();

  // Delta ELU since last poll
  const elu  = performance.eventLoopUtilization(_eluRef);
  _eluRef    = performance.eventLoopUtilization();

  res.json({
    memory: {
      heapUsed:     mem.heapUsed,
      heapTotal:    mem.heapTotal,
      rss:          mem.rss,
      external:     mem.external,
      arrayBuffers: mem.arrayBuffers,
    },
    eventLoop: {
      lagCurrentMs: Math.round(_elLagCurrentMs * 100) / 100,
      lagP99Ms:     _elLagP99(),
      utilization:  Math.round(elu.utilization * 1_000) / 1_000,
    },
    dbPool: {
      total:   pool.totalCount,
      idle:    pool.idleCount,
      waiting: pool.waitingCount,
    },
    process: {
      openFDs:      countOpenFDs(),
      inFlight:     getInFlight(),
      activeSse:    getActiveSse(),
    },
    uptime: Math.floor(process.uptime()),
  });
});

/**
 * SSE test endpoint — for load / stress testing only.
 *
 * Opens a server-sent-event stream that emits a heartbeat every second and
 * closes after `hold` milliseconds (default 10 s, max 60 s).  Used to test:
 *   - SSE connection holding and FD growth under concurrent connections
 *   - Server-side cleanup when the client disconnects early (AbortController)
 *   - Event-loop lag under many simultaneous long-lived SSE connections
 *
 * Not in the OpenAPI spec and not behind auth — internal tooling only.
 */
router.get("/healthz/sse-test", (req, res) => {
  const holdMs = Math.min(
    parseInt(String(req.query["hold"] ?? "10000"), 10) || 10_000,
    60_000,
  );

  res.setHeader("Content-Type",  "text/event-stream");
  res.setHeader("Cache-Control", "no-cache, no-transform");
  res.setHeader("Connection",    "keep-alive");
  res.setHeader("X-Accel-Buffering", "no");
  res.flushHeaders();

  incActiveSse();
  let cleaned = false;
  function cleanup() {
    if (!cleaned) { cleaned = true; decActiveSse(); }
  }

  let tick = 0;
  const hb = setInterval(() => {
    res.write(`data: ${JSON.stringify({ t: ++tick })}\n\n`);
  }, 1_000);

  const end = setTimeout(() => {
    clearInterval(hb);
    res.write(`data: ${JSON.stringify({ done: true })}\n\n`);
    res.end();
    cleanup();
  }, holdMs);

  req.on("close", () => {
    clearInterval(hb);
    clearTimeout(end);
    cleanup();
  });
});

export default router;
