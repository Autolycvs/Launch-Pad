import express, { type Express, type Request, type Response, type NextFunction } from "express";
import cors from "cors";
import cookieParser from "cookie-parser";
import pinoHttp from "pino-http";
import { authMiddleware } from "./middlewares/authMiddleware";
import router from "./routes";
import { logger } from "./lib/logger";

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
          id: req.id,
          method: req.method,
          url: req.url?.split("?")[0],
        };
      },
      res(res) {
        return {
          statusCode: res.statusCode,
        };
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
app.use(express.json());
app.use(express.urlencoded({ extended: true }));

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
  if (req.path.endsWith("/stream")) {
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
  res.on("close", () => clearTimeout(timer));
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
 */
app.use((err: unknown, req: Request, res: Response, _next: NextFunction): void => {
  req.log.error({ err }, "Unhandled error");
  if (!res.headersSent) {
    /**
     * body-parser / express.json() attaches a numeric `.status` (typically 400)
     * and `.type = 'entity.parse.failed'` to SyntaxErrors from malformed JSON.
     * Forward that status rather than collapsing every error into 500.
     */
    const errObj = err as Record<string, unknown> | undefined;
    const httpStatus =
      typeof errObj?.status === "number" && errObj.status >= 400 && errObj.status < 600
        ? errObj.status
        : 500;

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
