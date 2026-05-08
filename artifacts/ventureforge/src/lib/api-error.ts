/**
 * Extracts a user-readable error message from a React Query / axios error.
 *
 * Orval-generated hooks use axios under the hood and throw an AxiosError when
 * the server responds with a non-2xx status. The server always returns
 * `{ error: "..." }` in the response body for structured failures, and that
 * is the most actionable message to show the user.
 *
 * Falls back through:
 *   response.data.error  (server-structured error)
 *   response.data.message
 *   err.message          (axios/network-level message)
 *   fallback             (caller-provided default)
 */
export function extractApiError(err: unknown, fallback: string): string {
  if (!err) return fallback;
  const e = err as Record<string, unknown>;
  const data = (e.response as Record<string, unknown> | undefined)?.data as
    | Record<string, unknown>
    | undefined;
  if (typeof data?.error === "string" && data.error) return data.error;
  if (typeof data?.message === "string" && data.message) return data.message;
  if (typeof e.message === "string" && e.message) return e.message;
  return fallback;
}

/**
 * Returns true for error status codes where a retry will never succeed.
 * React Query's `retry` function uses this to avoid wasting requests on
 * 4xx client errors (auth failures, validation errors, not-found, etc.).
 */
export function isClientError(err: unknown): boolean {
  const e = err as Record<string, unknown> | undefined;
  const status =
    (e?.response as Record<string, unknown> | undefined)?.status ??
    e?.status;
  return typeof status === "number" && status >= 400 && status < 500;
}
