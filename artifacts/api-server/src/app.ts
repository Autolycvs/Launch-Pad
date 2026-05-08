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
    const clientMessage =
      process.env.NODE_ENV === "production"
        ? "Internal server error"
        : err instanceof Error
          ? err.message
          : "Internal server error";
    res.status(500).json({ error: clientMessage });
  }
});

export default app;
