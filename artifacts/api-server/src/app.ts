import express, { type Express, type Request, type Response, type NextFunction } from "express";
import cors from "cors";
import cookieParser from "cookie-parser";
import pinoHttp from "pino-http";
import { authMiddleware } from "./middlewares/authMiddleware";
import router from "./routes";
import { logger } from "./lib/logger";
import { incInFlight, makeInflightDecrement } from "./lib/server-state";

const app: Express = express();

/**
 * Allowed CORS origins:
 * - Same-origin requests (origin === undefined) are always allowed.
 * - Any *.replit.dev, *.replit.app, or *.repl.co subdomain is allowed —
 *   this covers Replit dev previews and all production deployments.
 * - In non-production environments, localhost is also allowed for local tooling.
 *
 * Combining credentials: true with origin: true (reflect any origin) is a
 * CORS misconfiguration — it allows any website to make credentialed requests
 * as a logged-in user. We use an explicit allowlist instead.
 */
function isCorsAllowed(origin: string | undefined): boolean {
  if (!origin) return true; // same-origin — no Origin header sent by browser
  try {
    const { hostname } = new URL(origin);
    if (
      hostname.endsWith(".replit.dev") ||
      hostname.endsWith(".replit.app") ||
      hostname.endsWith(".repl.co")
    ) {
      return true;
    }
    if (process.env.NODE_ENV !== "production" && hostname === "localhost") {
      return true;
    }
    return false;
  } catch {
    return false;
  }
}

app.use(
  pinoHttp({
    logger,
    serializers: {
      req(req) {
        return {
          id:     req.id,
          method: req.method,
          url:    req.url?.split("?")[0],
        };
      },
      res(res) {
        return { statusCode: res.statusCode };
      },
    },
  }),
);
app.use(
  cors({
    credentials: true,
    origin(origin, callback) {
      if (isCorsAllowed(origin)) {
        callback(null, true);
      } else {
        callback(new Error(`CORS: origin '${origin}' is not allowed`));
      }
    },
  }),
);
app.use(cookieParser());

/**
 * Body-parser limits.
 *
 * Default was 100 KB (express default).  Raised to 1 MB to allow users to
 * store large memory entries (research notes, transcripts, etc.) without
 * hitting unexpected 413s.  Requests beyond 1 MB are rejected immediately
 * with a clear 413 before touching any DB connection.
 *
 * Body-parser errors (413, malformed JSON → 400) are forwarded to the global
 * error handler, which reads the numeric `.status` from the error object and
 * returns it verbatim so the client sees the correct HTTP status code.
 */
app.use(express.json({ limit: "1mb" }));
app.use(express.urlencoded({ extended: true, limit: "1mb" }));

/**
 * In-flight request counter.
 *
 * Increments on every incoming request and decrements on response finish or
 * premature close.  Exposed via /api/healthz/metrics for real-time load
 * monitoring and load-test observability.
 *
 * A one-shot decrement function (created by makeInflightDecrement) prevents
 * double-decrements when both "finish" and "close" fire on the same response
 * (which can happen for keep-alive connections under load).
 */
app.use((req: Request, res: Response, next: NextFunction): void => {
  incInFlight();
  const dec = makeInflightDecrement();
  res.on("finish", dec);
  res.on("close",  dec);
  next();
});

/**
 * Request timeout guard.
 *
 * If a non-streaming route does not produce a response within 25 seconds the
 * guard sends a 503 and logs a warning. This prevents stalled DB queries or
 * upstream calls from holding connections indefinitely and exhausting the
 * connection pool.
 *
 * SSE streaming endpoints (/stream suffix) are excluded — they are
 * intentionally long-lived and have their own per-call timeout inside the
 * route handler (OPENAI_TIMEOUT_MS = 90 s).
 */
const REQUEST_TIMEOUT_MS = 25_000;

app.use((req: Request, res: Response, next: NextFunction): void => {
  if (req.path.endsWith("/stream") || req.path.includes("/sse")) {
    next();
    return;
  }

  const timer = setTimeout(() => {
    if (!res.headersSent) {
      logger.warn({ method: req.method, path: req.path }, "Request timed out");
      res.status(503).json({
        error: "Request timed out. The service may be under load — please try again.",
      });
    }
  }, REQUEST_TIMEOUT_MS);

  res.on("finish", () => clearTimeout(timer));
  res.on("close",  () => clearTimeout(timer));
  next();
});

app.use(authMiddleware);
app.use("/api", router);

/**
 * Global error handler.
 *
 * The full error (including stack) is recorded server-side via pino, but
 * only a generic message is returned to the client in production to avoid
 * leaking internal implementation details (DB query text, file paths, etc.).
 *
 * Handles body-parser errors explicitly:
 *   - 400  entity.parse.failed — malformed JSON body
 *   - 413  entity.too.large    — body exceeds the 1 MB limit
 */
app.use((err: unknown, req: Request, res: Response, _next: NextFunction): void => {
  req.log.error({ err }, "Unhandled error");
  if (!res.headersSent) {
    const errObj = err as Record<string, unknown> | undefined;
    const httpStatus =
      typeof errObj?.status === "number" && errObj.status >= 400 && errObj.status < 600
        ? errObj.status
        : 500;

    // 413 Payload Too Large — give the client a human-readable message
    if (httpStatus === 413) {
      res.status(413).json({ error: "Request body too large. Maximum allowed size is 1 MB." });
      return;
    }

    const clientMessage =
      process.env.NODE_ENV === "production"
        ? httpStatus === 500 ? "Internal server error" : String(errObj?.message ?? "Bad request")
        : err instanceof Error
          ? err.message
          : "Internal server error";

    res.status(httpStatus).json({ error: clientMessage });
  }
});

export default app;
