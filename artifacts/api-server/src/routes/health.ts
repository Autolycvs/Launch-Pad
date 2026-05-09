import { Router, type IRouter } from "express";
import { performance } from "node:perf_hooks";
import { HealthCheckResponse } from "@workspace/api-zod";
import { pool } from "@workspace/db";

const router: IRouter = Router();

// ─── Event-Loop Lag Monitor ────────────────────────────────────────────────────
//
// Measures the delay between scheduling a setImmediate callback and it executing.
// Under load, the callback is pushed to the back of the queue behind active
// I/O and timers — the gap is a proxy for event-loop lag in ms.
//
// Rolling window: 1 200 samples × 100 ms ≈ 2 minutes of history.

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

// ─── Event-Loop Utilization ────────────────────────────────────────────────────
//
// performance.eventLoopUtilization() measures the fraction of wall-clock time
// the event loop spends actively running callbacks (vs waiting for I/O).
// 0.0 = always idle; 1.0 = always busy (100% blocked).
// We take a delta measurement on every /metrics call so the value reflects
// activity since the last poll, not since process start.

let _eluRef = performance.eventLoopUtilization();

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
 * Internal observability endpoint.
 *
 * Exposes Node.js heap stats, event-loop health (lag + utilization), and
 * pg connection-pool counters so that load tests and monitoring scripts can
 * detect memory growth, event-loop blocking, and pool saturation without
 * needing SSH or process-level access.
 *
 * Not behind requireAuth — the data is operational (no user data), and
 * callers are internal tooling on the same network.
 */
router.get("/healthz/metrics", (_req, res) => {
  const mem = process.memoryUsage();

  // Delta ELU since last /metrics call
  const elu = performance.eventLoopUtilization(_eluRef);
  _eluRef = performance.eventLoopUtilization();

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
      utilization:  Math.round(elu.utilization * 1000) / 1000, // 0.000–1.000
    },
    dbPool: {
      total:   pool.totalCount,
      idle:    pool.idleCount,
      waiting: pool.waitingCount,
    },
    uptime: Math.floor(process.uptime()),
  });
});

export default router;
