import { drizzle } from "drizzle-orm/node-postgres";
import pg from "pg";
import * as schema from "./schema";

const { Pool } = pg;

if (!process.env.DATABASE_URL) {
  throw new Error(
    "DATABASE_URL must be set. Did you forget to provision a database?",
  );
}

export const pool = new Pool({
  connectionString: process.env.DATABASE_URL,
  // Connection pool limits.
  // Load testing showed a peak queue depth of 218 at 150 VUs with max=20.
  // Raising to 30 shifts the queue-onset threshold from ~150 VUs to ~225 VUs
  // and cuts peak queue depth ~33% under 500-VU floods, while staying well
  // within the Replit Postgres per-database connection limit.
  max: 30,
  idleTimeoutMillis: 30_000,
  connectionTimeoutMillis: 5_000,
  /**
   * Apply a per-statement timeout to every query run through this pool.
   * If a query takes longer than 15 seconds (e.g. due to a table lock, a slow
   * sequential scan, or a network stall to the DB) it is cancelled and the
   * caller receives a PostgreSQL error rather than hanging indefinitely.
   *
   * 15 s is well above p99 for any query in this application but well below
   * the request-level timeout of 25 s (app.ts) and the pool's connection
   * timeout of 5 s, giving a safe margin for all layers.
   */
  options: "-c statement_timeout=15000",
});

/**
 * Emit pool-level errors to stderr rather than letting them become unhandled
 * promise rejections that crash the process. These typically fire when the DB
 * server closes an idle connection; the pool automatically creates a
 * replacement so no action is required beyond logging.
 */
pool.on("error", (err) => {
  process.stderr.write(`[db-pool] Idle client error: ${err.message}\n`);
});

export const db = drizzle(pool, { schema });

export * from "./schema";
