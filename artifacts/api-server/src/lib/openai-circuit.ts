/**
 * OpenAI Circuit Breaker + Exponential-Backoff Retry
 *
 * State machine  ──────────────────────────────────────────────────────────
 *
 *   CLOSED ──[≥5 failures]──► OPEN ──[30 s elapsed]──► HALF_OPEN
 *     ▲                                                     │
 *     └──────────────[probe succeeds]──────────────────────┘
 *                                                           │
 *                        OPEN ◄──[probe fails]─────────────┘
 *
 * CLOSED    – Normal operation; all calls pass through.
 * OPEN      – Fast-fail every call immediately.  After RESET_TIMEOUT_MS the
 *             breaker transitions to HALF_OPEN to probe whether the service
 *             has recovered.
 * HALF_OPEN – One probe call is allowed through.  Success closes the circuit;
 *             failure re-opens it and resets the timer.
 *
 * Retry policy  ────────────────────────────────────────────────────────────
 *
 *   Attempt 0  immediately
 *   Attempt 1  after  1 000 ms  (2^0 × baseDelay)
 *   Attempt 2  after  2 000 ms  (2^1 × baseDelay)
 *
 *   Only retried: 429 rate-limit, transient 5xx, network errors.
 *   Never retried: AbortError / TimeoutError, 4xx client errors (except 429).
 *
 * Infinite-retry protection  ───────────────────────────────────────────────
 *   Hard cap: MAX_RETRIES = 2 (3 total attempts).
 *   Each retry also records a failure, so repeated 429s will open the circuit
 *   after FAILURE_THRESHOLD attempts across requests.
 */

import OpenAI from "openai";
import { logger } from "./logger";

// ---------------------------------------------------------------------------
// Configuration
// ---------------------------------------------------------------------------

const FAILURE_THRESHOLD = 5;       // consecutive failures before tripping
const RESET_TIMEOUT_MS  = 30_000;  // ms before trying a probe after OPEN
const RETRY_BASE_DELAY_MS = 1_000; // base for exponential backoff
const MAX_RETRIES = 2;             // attempts 1 + 2 retries = 3 total

// ---------------------------------------------------------------------------
// State
// ---------------------------------------------------------------------------

const enum State { CLOSED, OPEN, HALF_OPEN }

let _state         : State = State.CLOSED;
let _failures      : number = 0;
let _lastFailureAt : number = 0;
let _probeAllowed  : boolean = false;

function currentState(): State {
  if (_state === State.OPEN && Date.now() - _lastFailureAt >= RESET_TIMEOUT_MS) {
    _state = State.HALF_OPEN;
    _probeAllowed = true;
    logger.info("OpenAI circuit breaker → HALF_OPEN (probe window open)");
  }
  return _state;
}

// ---------------------------------------------------------------------------
// Public interface
// ---------------------------------------------------------------------------

/** Snapshot of the circuit breaker for health / diagnostics. */
export function circuitState(): {
  state: "CLOSED" | "OPEN" | "HALF_OPEN";
  failures: number;
  retryAfterSeconds: number | null;
} {
  const s = currentState();
  return {
    state: s === State.CLOSED ? "CLOSED" : s === State.OPEN ? "OPEN" : "HALF_OPEN",
    failures: _failures,
    retryAfterSeconds:
      s === State.OPEN
        ? Math.ceil((RESET_TIMEOUT_MS - (Date.now() - _lastFailureAt)) / 1000)
        : null,
  };
}

/** Custom error thrown when a call is rejected by an open circuit. */
export class OpenAICircuitOpenError extends Error {
  readonly retryAfterSeconds: number;
  constructor(retryAfterSeconds: number) {
    super(
      `AI service is temporarily unavailable (circuit open). ` +
      `Too many recent failures — please try again in ${retryAfterSeconds} seconds.`,
    );
    this.name = "OpenAICircuitOpenError";
    this.retryAfterSeconds = retryAfterSeconds;
  }
}

function checkCircuit(): void {
  const s = currentState();
  if (s === State.OPEN) {
    const remaining = Math.ceil(
      (RESET_TIMEOUT_MS - (Date.now() - _lastFailureAt)) / 1000,
    );
    throw new OpenAICircuitOpenError(remaining);
  }
  if (s === State.HALF_OPEN && !_probeAllowed) {
    throw new OpenAICircuitOpenError(
      Math.ceil(RESET_TIMEOUT_MS / 1000),
    );
  }
  _probeAllowed = false; // consume the probe token
}

export function recordSuccess(): void {
  if (_state === State.HALF_OPEN) {
    logger.info("OpenAI circuit breaker → CLOSED (probe succeeded)");
  }
  _state    = State.CLOSED;
  _failures = 0;
}

export function recordFailure(err: unknown): void {
  _failures++;
  _lastFailureAt = Date.now();

  if (_state === State.HALF_OPEN) {
    _state = State.OPEN;
    logger.warn({ err: (err as Error)?.message }, "OpenAI circuit breaker → OPEN (probe failed)");
    return;
  }

  if (_state === State.CLOSED && _failures >= FAILURE_THRESHOLD) {
    _state = State.OPEN;
    logger.warn(
      { failures: _failures, threshold: FAILURE_THRESHOLD },
      "OpenAI circuit breaker → OPEN (failure threshold reached)",
    );
  }
}

/** Returns true when an error is transient and worth retrying. */
function isRetriable(err: unknown): boolean {
  const name = (err as Error)?.name;
  // Abort / timeout — propagate immediately, no retry
  if (name === "AbortError" || name === "TimeoutError") return false;
  // OpenAI SDK structured errors
  if (err instanceof OpenAI.APIError) {
    // 429 rate-limit — yes, back off and retry
    if (err.status === 429) return true;
    // Any other 4xx client error — won't change on retry
    if (err.status && err.status >= 400 && err.status < 500) return false;
    // 5xx server error — transient, retry
    if (err.status && err.status >= 500) return true;
  }
  // Network / DNS / unknown — assume transient
  return true;
}

/** Returns true for errors that should open the circuit. */
function shouldCountAsFailure(err: unknown): boolean {
  if (err instanceof OpenAICircuitOpenError) return false;
  const name = (err as Error)?.name;
  if (name === "AbortError") return false; // user cancel is not a service failure
  if (name === "TimeoutError") return true; // service timeout counts
  if (err instanceof OpenAI.APIError) {
    // 4xx client errors (except 429) are not service failures
    if (err.status && err.status >= 400 && err.status < 500 && err.status !== 429) return false;
  }
  return true;
}

/**
 * Runs `fn` through the circuit breaker with exponential-backoff retries.
 *
 * @param fn    - A thunk that calls the OpenAI SDK.
 * @param reqLog - Per-request pino logger (from req.log) for correlated tracing.
 */
export async function withOpenAIRetry<T>(
  fn: () => Promise<T>,
  reqLog: typeof logger,
): Promise<T> {
  let lastErr: unknown;

  for (let attempt = 0; attempt <= MAX_RETRIES; attempt++) {
    try {
      checkCircuit();
      const result = await fn();
      recordSuccess();
      return result;
    } catch (err) {
      lastErr = err;

      // Circuit open — fail fast, don't burn another attempt or add delay
      if (err instanceof OpenAICircuitOpenError) throw err;

      if (shouldCountAsFailure(err)) {
        recordFailure(err);
      }

      const retriable = isRetriable(err);

      if (!retriable || attempt >= MAX_RETRIES) {
        // Not retriable, or exhausted retries
        if (attempt > 0) {
          reqLog.warn({ err: (err as Error)?.message, attempt }, "OpenAI call failed after retries");
        }
        break;
      }

      const delayMs = Math.pow(2, attempt) * RETRY_BASE_DELAY_MS;
      reqLog.warn(
        { err: (err as Error)?.message, attempt: attempt + 1, maxRetries: MAX_RETRIES, delayMs },
        "OpenAI call failed; retrying with exponential backoff",
      );
      await new Promise<void>((resolve) => setTimeout(resolve, delayMs));
    }
  }

  throw lastErr;
}
