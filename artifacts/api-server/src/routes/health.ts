import { Router, type IRouter } from "express";
import { HealthCheckResponse } from "@workspace/api-zod";
import { pool } from "@workspace/db";

const router: IRouter = Router();

/**
 * Liveness + readiness probe.
 *
 * Returns 200 only when the server can reach the database.
 * Any infrastructure that relies on this endpoint (load balancers, monitors)
 * will see a non-200 response when the DB connection is unavailable and can
 * act accordingly (stop routing traffic, page on-call, etc.).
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
 * Internal observability endpoint — intentionally not in the OpenAPI spec.
 *
 * Exposes Node.js heap stats and pg connection-pool counters so that load
 * tests and monitoring scripts can detect memory growth and pool saturation
 * without needing SSH or process-level access.
 *
 * Not behind requireAuth: the data is operational (no user data), and callers
 * are internal tooling running in the same network.
 */
router.get("/healthz/metrics", (_req, res) => {
  const mem = process.memoryUsage();
  res.json({
    memory: {
      heapUsed: mem.heapUsed,
      heapTotal: mem.heapTotal,
      rss: mem.rss,
    },
    dbPool: {
      total: pool.totalCount,
      idle: pool.idleCount,
      waiting: pool.waitingCount,
    },
    uptime: Math.floor(process.uptime()),
  });
});

export default router;
