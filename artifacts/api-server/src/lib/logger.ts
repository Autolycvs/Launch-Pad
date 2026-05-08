import pino from "pino";

const isProduction = process.env.NODE_ENV === "production";

export const logger = pino({
  level: process.env.LOG_LEVEL ?? "info",
  /**
   * Redact sensitive fields from all log output.
   *
   * Authorization / Cookie / Set-Cookie: prevent bearer tokens and session
   *   cookies from appearing in log streams.
   * err.config.headers.*: axios/openai-sdk attaches the full request config
   *   (including Authorization) to error objects — redact to be safe.
   * err.request._header: node http module attaches the serialised request
   *   headers (including Authorization) to ECONNREFUSED errors.
   */
  redact: {
    paths: [
      "req.headers.authorization",
      "req.headers.cookie",
      "res.headers['set-cookie']",
      "err.config.headers.authorization",
      "err.config.headers.Authorization",
      "err.request._header",
      "*.password",
      "*.passwd",
      "*.secret",
    ],
    censor: "[REDACTED]",
  },
  ...(isProduction
    ? {}
    : {
        transport: {
          target: "pino-pretty",
          options: { colorize: true },
        },
      }),
});
