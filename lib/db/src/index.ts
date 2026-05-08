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
  // Connection pool limits — keeps the footprint small while allowing
  // short bursts of concurrent requests.
  max: 10,
  idleTimeoutMillis: 30_000,
  connectionTimeoutMillis: 5_000,
});

/**
 * Emit pool-level errors to stderr rather than letting them become
 * unhandled promise rejections that crash the process.  These typically
 * fire when the DB server closes an idle connection; the pool automatically
 * creates a replacement so no action is required beyond logging.
 */
pool.on("error", (err) => {
  // Can't use the pino logger here (circular dep risk), so fall back to stderr.
  process.stderr.write(`[db-pool] Idle client error: ${err.message}\n`);
});

export const db = drizzle(pool, { schema });

export * from "./schema";
