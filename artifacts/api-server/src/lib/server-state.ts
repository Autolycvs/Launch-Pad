/**
 * Shared server-state counters.
 *
 * A thin module so that app.ts, route handlers, and health.ts can all
 * read/write these counters without creating circular imports.
 *
 * All values are process-local and approximate — they do NOT reset across
 * requests and are NOT persisted. Use them only for real-time observability.
 */

// ─── In-flight HTTP requests ───────────────────────────────────────────────────

let _inFlight = 0;

export const getInFlight  = () => _inFlight;
export const incInFlight  = () => { _inFlight++; };
/** Idempotent decrement — uses a flag to avoid double-decrements from both
 *  "finish" and "close" firing on the same response. */
export function makeInflightDecrement(): () => void {
  let done = false;
  return () => { if (!done) { done = true; _inFlight--; } };
}

// ─── Active SSE connections ────────────────────────────────────────────────────

let _activeSse = 0;

export const getActiveSse = () => _activeSse;
export const incActiveSse = () => { _activeSse++; };
export const decActiveSse = () => { if (_activeSse > 0) _activeSse--; };
