// Auth throttles — sign-in, MFA verify, password reset — kept in Postgres
// (auth_throttle, migration 0059) so a restart does not clear a lockout and
// every instance sees the same count.
//
// If the table cannot be used (migration 0059 not applied yet, or the database
// is unreachable) each call falls back to a per-process Map with the same
// rules — the pre-0059 behaviour. It degrades to weaker, never to none, and
// never blocks sign-in outright.

import "server-only";
import { supabase } from "./supabase";

const mem = new Map<string, { count: number; windowStart: number; lockedUntil: number }>();
let warned = false;

function fallback(err: unknown): void {
  if (warned) return;
  warned = true;
  console.error(`[throttle] auth_throttle unavailable, using in-memory limits — apply supabase/migrations/0059_auth_throttle.sql: ${err instanceof Error ? err.message : String(err)}`);
}

/** The same rules as the SQL function auth_throttle_hit, in memory. Exported for scripts/check-login-throttle.ts. */
export function memHit(key: string, max: number, windowS: number, lockS: number): boolean {
  const now = Date.now();
  const e = mem.get(key) ?? { count: 0, windowStart: now, lockedUntil: 0 };
  if (e.lockedUntil > now) return true;
  if (now - e.windowStart > windowS * 1000) { e.count = 0; e.windowStart = now; }
  if (++e.count >= max) { e.count = 0; e.lockedUntil = now + lockS * 1000; }
  mem.set(key, e);
  if (mem.size > 1000) for (const [k, v] of mem) if (v.lockedUntil < now && now - v.windowStart > 3_600_000) mem.delete(k);
  return false;
}

/**
 * Counts one hit. True when the key was already locked, i.e. this hit is
 * refused. The `max`-th hit inside `windowS` is allowed and locks for `lockS`.
 */
export async function throttleHit(key: string, max: number, windowS: number, lockS: number): Promise<boolean> {
  try {
    const { data, error } = await supabase().rpc("auth_throttle_hit", { p_key: key, p_max: max, p_window_s: windowS, p_lock_s: lockS });
    if (error) throw new Error(error.message);
    return data === true;
  } catch (err) {
    fallback(err);
    return memHit(key, max, windowS, lockS);
  }
}

export async function throttleLocked(key: string): Promise<boolean> {
  if ((mem.get(key)?.lockedUntil ?? 0) > Date.now()) return true;
  try {
    const { data, error } = await supabase().from("auth_throttle").select("locked_until").eq("key", key).maybeSingle();
    if (error) throw new Error(error.message);
    return !!data && new Date(data.locked_until).getTime() > Date.now();
  } catch (err) {
    fallback(err);
    return false;
  }
}

export async function throttleClear(key: string): Promise<void> {
  mem.delete(key);
  try {
    const { error } = await supabase().from("auth_throttle").delete().eq("key", key);
    if (error) throw new Error(error.message);
  } catch (err) {
    fallback(err);
  }
}

// Failed sign-ins — keyed on (email, ip) so one address being guessed from one
// place locks, while a typo from the real user on another network does not.
// The ip is only known behind the load balancer (TRUSTED_PROXY=1, see
// accessLog.ts clientIp); without it every caller shares one key per email.
const MAX_FAILURES = 5;
const LOCKOUT_S = 15 * 60;

const key = (email: string, ip: string | null) => `login:${email.toLowerCase()}|${ip ?? "?"}`;

export const isLoginLocked = (email: string, ip: string | null) => throttleLocked(key(email, ip));

export async function recordLoginFailure(email: string, ip: string | null): Promise<void> {
  await throttleHit(key(email, ip), MAX_FAILURES, LOCKOUT_S, LOCKOUT_S);
}

export const clearLoginFailures = (email: string, ip: string | null) => throttleClear(key(email, ip));
