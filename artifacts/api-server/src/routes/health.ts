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

export default router;
