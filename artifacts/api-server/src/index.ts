import app from "./app";
import { logger } from "./lib/logger";
import { cleanupExpiredSessions } from "./lib/auth";

// ---------------------------------------------------------------------------
// Required environment variable validation
// Hard crash here is intentional: a misconfigured server should never serve
// traffic. Fail-fast at boot is preferable to silent runtime failures.
// ---------------------------------------------------------------------------

const rawPort = process.env["PORT"];
if (!rawPort) {
  throw new Error("PORT environment variable is required but was not provided.");
}
const port = Number(rawPort);
if (Number.isNaN(port) || port <= 0) {
  throw new Error(`Invalid PORT value: "${rawPort}"`);
}

// SESSION_SECRET is validated inside lib/auth.ts at module load time.
// If it is absent the import above will have already thrown and aborted boot.

// ---------------------------------------------------------------------------
// Optional / soft-warning environment variables
// ---------------------------------------------------------------------------

if (!process.env["REPL_ID"]) {
  logger.warn(
    "REPL_ID is not set. The OIDC login flow requires REPL_ID as the " +
    "client_id — authentication will not work until this is set.",
  );
}

if (!process.env["AI_INTEGRATIONS_OPENAI_BASE_URL"]) {
  logger.warn(
    "AI_INTEGRATIONS_OPENAI_BASE_URL is not set. Agent runs will attempt to " +
    "reach api.openai.com and will fail unless a real OpenAI API key is also " +
    "provided. In Replit: add the OpenAI AI Integration to this project.",
  );
}

if (!process.env["AI_INTEGRATIONS_OPENAI_API_KEY"]) {
  logger.warn(
    "AI_INTEGRATIONS_OPENAI_API_KEY is not set. Agent runs will use the " +
    "'placeholder' key and will fail with HTTP 401. In Replit: add the " +
    "OpenAI AI Integration to this project.",
  );
}

// ---------------------------------------------------------------------------
// Start server
// ---------------------------------------------------------------------------

app.listen(port, (err) => {
  if (err) {
    logger.error({ err }, "Error listening on port");
    process.exit(1);
  }
  logger.info({ port }, "Server listening");
});

// ---------------------------------------------------------------------------
// Periodic session cleanup
// Expired sessions are soft-deleted lazily (on first access) and also swept
// by this background job every hour to prevent unbounded table growth.
// The first run fires 5 minutes after boot to avoid startup contention.
// ---------------------------------------------------------------------------

setTimeout(() => {
  void (async () => {
    try {
      const deleted = await cleanupExpiredSessions();
      if (deleted > 0) logger.info({ deleted }, "Cleaned up expired sessions");
    } catch (err) {
      logger.error({ err }, "Failed to clean up expired sessions on startup sweep");
    }
  })();

  setInterval(() => {
    void (async () => {
      try {
        const deleted = await cleanupExpiredSessions();
        if (deleted > 0) logger.info({ deleted }, "Cleaned up expired sessions");
      } catch (err) {
        logger.error({ err }, "Failed to clean up expired sessions");
      }
    })();
  }, 60 * 60 * 1000); // every hour
}, 5 * 60 * 1000); // first run after 5 min
