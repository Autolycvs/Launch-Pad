import * as client from "openid-client";
import crypto from "crypto";
import { type Request, type Response } from "express";
import { db, sessionsTable } from "@workspace/db";
import { eq, lt } from "drizzle-orm";

export interface AuthUser {
  id: string;
  email: string | null;
  firstName: string | null;
  lastName: string | null;
  profileImageUrl: string | null;
}

/**
 * SESSION_SECRET is required at module load time.
 * It is used to HMAC-sign every session cookie, providing:
 *   1. Tamper detection — any bit flip in the cookie value is caught before
 *      a DB query is even attempted.
 *   2. Instant rotation — changing SESSION_SECRET invalidates all existing
 *      sessions immediately (users are prompted to re-login), with no DB
 *      changes required.
 *   3. Defense-in-depth against timing oracles — invalid signatures are
 *      rejected with a constant-time comparison before hitting the DB.
 */
const SESSION_SECRET = process.env.SESSION_SECRET;
if (!SESSION_SECRET) {
  throw new Error(
    "SESSION_SECRET environment variable is required but was not set. " +
    "Generate a strong random value (e.g. openssl rand -hex 32) and add it " +
    "as a Replit Secret before starting the server.",
  );
}

export const ISSUER_URL = process.env.ISSUER_URL ?? "https://replit.com/oidc";
export const SESSION_COOKIE = "sid";
export const SESSION_TTL = 7 * 24 * 60 * 60 * 1000;

export interface SessionData {
  user: AuthUser;
  access_token: string;
  refresh_token?: string;
  expires_at?: number;
}

// ---------------------------------------------------------------------------
// Cookie signing / verification
// ---------------------------------------------------------------------------

/**
 * Signs a raw session ID with HMAC-SHA256 and returns the value to store
 * in the browser cookie: `<sid>.<hex-signature>`.
 */
function signSid(sid: string): string {
  const mac = crypto
    .createHmac("sha256", SESSION_SECRET!)
    .update(sid)
    .digest("hex");
  return `${sid}.${mac}`;
}

/**
 * Verifies the HMAC signature of a cookie value and returns the raw SID,
 * or `null` if the value is missing, malformed, or tampered with.
 *
 * Uses `timingSafeEqual` so the comparison takes constant time regardless
 * of how many bytes match, preventing timing side-channel attacks.
 */
function verifySid(cookieValue: string): string | null {
  const dot = cookieValue.lastIndexOf(".");
  if (dot === -1) return null;

  const sid = cookieValue.slice(0, dot);
  const providedMac = cookieValue.slice(dot + 1);

  const expectedMac = crypto
    .createHmac("sha256", SESSION_SECRET!)
    .update(sid)
    .digest("hex");

  try {
    const a = Buffer.from(providedMac, "hex");
    const b = Buffer.from(expectedMac, "hex");
    if (a.length !== b.length) return null;
    if (!crypto.timingSafeEqual(a, b)) return null;
  } catch {
    return null;
  }

  return sid;
}

// ---------------------------------------------------------------------------
// OIDC client
// ---------------------------------------------------------------------------

let oidcConfig: client.Configuration | null = null;

export async function getOidcConfig(): Promise<client.Configuration> {
  if (!oidcConfig) {
    oidcConfig = await client.discovery(
      new URL(ISSUER_URL),
      process.env.REPL_ID!,
    );
  }
  return oidcConfig;
}

// ---------------------------------------------------------------------------
// Session CRUD
// ---------------------------------------------------------------------------

/**
 * Creates a new session row in the DB and returns the *signed* cookie value
 * that should be set on the response.
 */
export async function createSession(data: SessionData): Promise<string> {
  const sid = crypto.randomBytes(32).toString("hex");
  await db.insert(sessionsTable).values({
    sid,
    sess: data as unknown as Record<string, unknown>,
    expire: new Date(Date.now() + SESSION_TTL),
  });
  return signSid(sid);
}

export async function getSession(sid: string): Promise<SessionData | null> {
  const [row] = await db
    .select()
    .from(sessionsTable)
    .where(eq(sessionsTable.sid, sid));

  if (!row || row.expire < new Date()) {
    if (row) await deleteSession(sid);
    return null;
  }

  return row.sess as unknown as SessionData;
}

export async function updateSession(
  sid: string,
  data: SessionData,
): Promise<void> {
  await db
    .update(sessionsTable)
    .set({
      sess: data as unknown as Record<string, unknown>,
      expire: new Date(Date.now() + SESSION_TTL),
    })
    .where(eq(sessionsTable.sid, sid));
}

export async function deleteSession(sid: string): Promise<void> {
  await db.delete(sessionsTable).where(eq(sessionsTable.sid, sid));
}

/**
 * Deletes the session from the DB (if a raw SID is provided) and clears
 * the browser cookie.  Callers pass the raw SID returned by getSessionId —
 * signature verification has already happened at that point.
 */
export async function clearSession(
  res: Response,
  rawSid?: string,
): Promise<void> {
  if (rawSid) await deleteSession(rawSid);
  res.clearCookie(SESSION_COOKIE, { path: "/" });
}

/**
 * Extracts and verifies the session ID from the incoming request.
 *
 * Accepts the signed value from either:
 *   - `Authorization: Bearer <signed-sid>`  (mobile / token-based)
 *   - `sid` cookie                          (browser)
 *
 * Returns the raw (unsigned) SID for DB lookup, or `undefined` if the
 * cookie is absent or its signature is invalid.
 */
export function getSessionId(req: Request): string | undefined {
  let rawCookieValue: string | undefined;

  const authHeader = req.headers["authorization"];
  if (authHeader?.startsWith("Bearer ")) {
    rawCookieValue = authHeader.slice(7);
  } else {
    rawCookieValue = req.cookies?.[SESSION_COOKIE];
  }

  if (!rawCookieValue) return undefined;
  return verifySid(rawCookieValue) ?? undefined;
}

// ---------------------------------------------------------------------------
// Maintenance
// ---------------------------------------------------------------------------

/**
 * Deletes all expired session rows from the database.
 * Call this periodically (e.g. every hour) to prevent table bloat.
 */
export async function cleanupExpiredSessions(): Promise<number> {
  const result = await db
    .delete(sessionsTable)
    .where(lt(sessionsTable.expire, new Date()))
    .returning({ sid: sessionsTable.sid });
  return result.length;
}
