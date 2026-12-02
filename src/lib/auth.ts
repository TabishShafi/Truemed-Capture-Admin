// Authentication AND authorisation. SERVER ONLY.
//
// Two clients exist in this app and they must not be confused:
//
//   supabase.ts  — SERVICE ROLE. Bypasses row level security entirely. Used for
//                  every WRITE, for the background extraction pipeline (which
//                  has no session at all), and for the profile lookup below.
//   this file    — the USER's session, read from cookies. Answers two questions:
//                  who sent this request, and what are they allowed to do. The
//                  client it hands out is the one the READ path runs on, so RLS
//                  applies to it.
//
// The split used to be "identity here, data there, and they never meet". They
// meet now, and deliberately: loadProfile() reads the profile of the id that
// getUser() just verified, and every policy in migration 0014 asks the database
// the same question. One source of truth for who someone is.
//
// The gate still has to sit in front of everything — which is why every route
// calls requireUser() rather than relying on the proxy alone. Next's own
// documentation is explicit that proxy is for optimistic checks, not session
// management: it runs before the request, but a route reachable by any other
// path would be unguarded.

import "server-only";

import { createServerClient, type CookieOptions } from "@supabase/ssr";
import type { SupabaseClient, AuthenticatorAssuranceLevels, AMREntry } from "@supabase/supabase-js";
import { cookies } from "next/headers";
import type { NextRequest } from "next/server";
import { keepAliveFetch, supabase } from "./supabase";
import type { AppRole } from "./roles";
import { mfaRequired, mfaEnrollmentDeadlinePassed } from "./mfaConfig";
import { cookieKey } from "./authCookies";
import { recordAccess } from "./accessLog";
import { noteAuditActor } from "./auditContext";

export type { AppRole } from "./roles";
export { mfaRequired, mfaEnrollmentDeadlinePassed } from "./mfaConfig";

/**
 * Roles are a strict hierarchy: a super_admin can do everything a facility_admin
 * can, and so on down. requireMinRole() depends on that ordering.
 *
 * A future role that is ORTHOGONAL rather than higher — a read-only
 * cross-facility auditor, say — breaks the ladder and belongs in requireAnyRole()
 * instead of being wedged in here with a number.
 */
const ROLE_RANK: Record<AppRole, number> = {
  facility_user: 0,
  super_admin: 1,
};

export interface SessionUser {
  id: string;
  email: string;
  role: AppRole;
  /** The one facility this person belongs to. Null ONLY for super_admin. */
  facilityId: string | null;
  facilityName: string | null;
  /**
   * An invited account holds a live session from the moment the emailed link is
   * clicked, before any password exists. True until they set one.
   */
  mustSetPassword: boolean;
  /**
   * Supabase's own session identifier — one per sign-in, stable across every
   * request until sign-out or expiry. Read verified off the JWT (see
   * currentSession()'s getClaims() call), never generated here. Exists so the
   * audit log can group activity into real sessions instead of guessing at
   * one from timing — see lib/accessLog.ts.
   */
  sessionId: string;
  /**
   * aal1 = password only. aal2 = a TOTP challenge has been completed for
   * THIS session — see mfa.enroll()/challengeAndVerify() in lib/mfa.ts.
   * Read off the same verified JWT claims sessionId comes from, at no extra
   * cost. This is the actual 2FA enforcement signal — see checkGates() below.
   */
  aal: AuthenticatorAssuranceLevels;
  /**
   * Whether the ACCOUNT has a verified TOTP factor at all, independent of
   * whether this particular session has cleared it yet (that's `aal`).
   * Cached on profiles.mfa_enrolled rather than asked of Supabase's MFA API
   * live: mfa.getAuthenticatorAssuranceLevel() calls getUser() internally —
   * a second network round trip on every request, on top of the getClaims()
   * one currentSession() already pays. profiles is already queried once per
   * (cached) request for role/facility, so one more column here is free;
   * kept in sync at the only two places it can change — see lib/mfa.ts.
   */
  mfaEnrolled: boolean;
  /**
   * True when THIS session was established by verifyOtp() off a clicked
   * recovery/invite email link (src/app/auth/confirm/route.ts), not a
   * password grant. Read off the JWT's `amr` claim — see isRecoveryOriginSession()
   * below. This is the literal fix for the reference app's AUTHZ-VULN-09/18/19:
   * a plain signed-in session, however privileged, must not be sufficient to
   * strip someone's MFA factor — only proof they clicked the email can.
   */
  isRecoveryOrigin: boolean;
  /**
   * How many columns the review screen's field list renders in (1-3) — a
   * display preference, not an authorization concern. Read off the same
   * profiles query as everything else above, so it costs nothing extra.
   */
  reviewColumns: number;
  /** Their own pages-to-scan override (lib/scanPages.ts), null = the facility's default. */
  scanPages: number[] | null;
  /** The facility's default; null = every page. */
  facilityScanPages: number[] | null;
}

/**
 * NOTHING may be added to SessionUser that also exists on Response.
 *
 * The whole `SessionUser | Response` guard rests on the two types being
 * disjoint: `gate.email` is a type error until `instanceof Response` narrows it.
 * Add a field named `status`, `url`, `type`, `ok`, `headers`, `body` or
 * `bodyUsed` and that property becomes readable on the UN-narrowed union — the
 * guard still compiles and silently reads the Response instead. No test catches
 * this. All nine fields (as of the 2FA addition) are clear of that list.
 */

/**
 * How a signed-in person is named in the record: the part of their email before
 * the @.
 *
 * "tabish@truemedlis.com" is who they are to the identity provider; "tabish" is
 * who they are to a colleague reading "Approved by …". The full address adds a
 * domain that is the same for everyone here, and it is the reviewer's contact
 * detail sitting on a record beside patient data for no reason.
 *
 * Derived from the SESSION, never from the request body. Attribution that a client
 * can set is not attribution — anyone able to call the route could put someone
 * else's name on an approval, which is precisely what an audit field must not
 * allow.
 *
 * With several facilities this became ambiguous: admin@lab-a.com and
 * admin@lab-b.com both render as "admin". Facility-scoped views never show both
 * at once, but a super_admin looking across facilities sees two identical names.
 * The fix is an approved_by_user_id column beside the existing text; noted here
 * because the ambiguity is new and is not visible from this function alone.
 */
export function userDisplayName(user: SessionUser): string {
  const local = user.email.split("@")[0]?.trim();
  // Falls back to the id rather than to a placeholder: an approval has to be
  // attributable to something real, and "demo-user" on a clinical record is worse
  // than an opaque identifier.
  return local || user.id;
}

function requireEnv(name: string): string {
  const value = process.env[name];
  if (!value) throw new Error(`Missing ${name} — see .env.example`);
  return value;
}

/**
 * Session cookie attributes. Nothing in the browser reads the auth cookie —
 * there is no createBrowserClient anywhere — so httpOnly costs nothing and
 * keeps the session out of reach of any injected script. Shared with
 * src/proxy.ts so the three server clients cannot drift. Session lifetime is
 * set in Supabase Auth, not here: @supabase/ssr overrides maxAge.
 */
// 12h: the cookie is re-set on every token refresh, so this is "gone after
// 12h without use" in the browser. The server-side ceiling is Supabase's
// session timebox/inactivity_timeout (supabase/config.toml [auth.sessions] —
// mirror it in the hosted project's dashboard); without both, a copied cookie
// stayed valid for the @supabase/ssr default of 400 days.
export const SESSION_COOKIE_OPTIONS = {
  // Not Supabase's default name, which the capture app uses: browsers ignore
  // the port, so on localhost the two apps would otherwise share one login.
  name: "sb-truemed-admin-auth-token",
  httpOnly: true,
  secure: process.env.NODE_ENV === "production",
  sameSite: "lax" as const,
  path: "/",
  maxAge: 12 * 60 * 60,
};

/**
 * `amr` comes back as either bare strings or {method, timestamp} objects
 * depending on how the session was minted — normalised to method names only,
 * since that's the only part isRecoveryOriginSession() below needs.
 */
function amrMethods(amr: AMREntry[] | string[] | undefined): Array<{ method: string; timestamp: number | null }> {
  if (!amr) return [];
  return amr.map((entry) =>
    typeof entry === "string" ? { method: entry, timestamp: null } : { method: entry.method, timestamp: entry.timestamp ?? null }
  );
}

/**
 * How long after clicking a recovery link the session still counts as
 * "proved they own the mailbox". The flag used to hold for the whole session,
 * so a link clicked on Monday could strip MFA on Friday.
 */
const RECOVERY_FRESH_S = 15 * 60;

function hasFreshRecoveryOrigin(amr: AMREntry[] | string[] | undefined): boolean {
  const now = Date.now() / 1000;
  return amrMethods(amr).some(
    (e) => (e.method === "otp" || e.method === "magiclink") && e.timestamp !== null && now - e.timestamp < RECOVERY_FRESH_S
  );
}

/**
 * Was THIS session established by clicking a recovery/invite email link,
 * not a password grant? "otp" and "magiclink" are the AMR method names
 * Supabase's own verifyOtp() records — see src/app/auth/confirm/route.ts,
 * the one place in this app that produces a session this way.
 *
 * This is the actual fix for the reference app's AUTHZ-VULN-09/18/19 — see
 * SessionUser.isRecoveryOrigin's doc comment. Exported as its own named
 * check, not left as a bare boolean read at call sites, so every place that
 * needs "prove you own this email, not just that you're signed in" reads the
 * same self-documenting call rather than re-deriving the AMR check.
 */
export function isRecoveryOriginSession(user: SessionUser): boolean {
  return user.isRecoveryOrigin;
}

/**
 * Supabase client bound to the caller's cookies.
 *
 * Uses the ANON key deliberately. This client acts AS THE USER, so it must not
 * hold privileges the user doesn't have — handing it the service-role key
 * would make every session an administrator and make getUser() meaningless.
 *
 * It now also carries the read path, which is what the shared keep-alive
 * dispatcher is for: this client is rebuilt per request, and on Node's default
 * agent the 2.5s queue poll would open a fresh TLS connection every time.
 */
export async function sessionClient() {
  const cookieStore = await cookies();

  return createServerClient(requireEnv("SUPABASE_URL"), requireEnv("SUPABASE_ANON_KEY"), {
    global: { fetch: keepAliveFetch },
    cookieOptions: SESSION_COOKIE_OPTIONS,
    cookies: {
      getAll: () => cookieStore.getAll(),
      setAll: (toSet) => {
        try {
          for (const { name, value, options } of toSet) cookieStore.set(name, value, options);
        } catch {
          // Called from a Server Component, where cookies are read-only. The
          // proxy refreshes the session on every request, so nothing is lost.
        }
      },
    },
  });
}

/**
 * A session client that COLLECTS cookies instead of writing them through
 * next/headers.
 *
 * /auth/confirm returns a redirect rather than a JSON body, and the cookies
 * Supabase sets during verifyOtp have to ride on that specific response object.
 * This is the same hazard proxy.ts documents: hand back a different response and
 * the cookies are silently dropped, signing the user out mid-flow. Collecting
 * them explicitly makes that impossible to get wrong.
 */
export function collectingSessionClient(request: NextRequest) {
  const jar: Array<{ name: string; value: string; options: CookieOptions }> = [];

  const client = createServerClient(requireEnv("SUPABASE_URL"), requireEnv("SUPABASE_ANON_KEY"), {
    global: { fetch: keepAliveFetch },
    cookieOptions: SESSION_COOKIE_OPTIONS,
    cookies: {
      getAll: () => request.cookies.getAll(),
      setAll: (toSet) => {
        jar.push(...toSet);
      },
    },
  });

  return { client, jar };
}

/**
 * Sessions verified in the last minute, keyed by their auth cookies.
 *
 * getUser() is a network round trip to Supabase Auth (~250ms here), paid by
 * EVERY api route on EVERY request — it was half the latency of every call in
 * the app. A token is only ever cached AFTER getUser() has validated it, and
 * the key is the cookie payload itself, so a forged cookie can never hit the
 * cache — it fails validation exactly as before. The trade is that a revoked
 * session stays usable in this process for up to 60s, which is within the
 * lifetime the JWT already has.
 *
 * The entry now carries role and facility as well as identity. That is
 * deliberate and it costs nothing new: a role change is stale for the same 60
 * seconds a revoked session already is. Putting the role in the JWT instead
 * would have made it stale for the TOKEN's lifetime — an hour by default —
 * which is a different and much larger promise to break, and it would go stale
 * in the RLS layer too, where the backstop is supposed to be.
 *
 * Failures are cached as well. Without that, a deactivated user's browser polls
 * the queue every 2.5s and pays a getUser() plus a profile read every time,
 * forever.
 */
const AUTH_TTL_MS = 60_000;

export type AuthFailure = "signed_out" | "no_profile" | "inactive" | "facility_inactive";
export type AuthResult = { ok: true; user: SessionUser } | { ok: false; reason: AuthFailure };

const verifiedSessions = new Map<string, { userId: string | null; result: AuthResult; at: number }>();

// Shared with src/proxy.ts, which keeps its own separate cache keyed the same
// way — see lib/authCookies.ts for why the derivation is shared but the maps
// are not.

/**
 * Drops every cached entry for one person.
 *
 * Called after ANY change to their profile — role, facility, active flag,
 * password. The map is keyed by cookie payload rather than user id, so this
 * scans; it holds at most ~100 entries and profile changes are rare.
 *
 * Per-process, like the cache itself. With several instances the others still
 * carry the old answer for up to AUTH_TTL_MS — which is why the privileged
 * guards below read fresh instead of trusting this.
 */
export function invalidateSession(userId: string): void {
  for (const [key, entry] of verifiedSessions) {
    if (entry.userId === userId) verifiedSessions.delete(key);
  }
}

// A forgetCurrentSession() used to live here, reading the cookies itself to
// delete its own entry. It was removed rather than fixed: anything that has
// already touched the Supabase client this request may have triggered a token
// refresh, which REWRITES the auth cookies, so reading them afterwards hashes
// the new values, computes a key matching nothing, and silently deletes
// nothing. Sign-out uses invalidateSession(userId) above instead — keyed on
// something a refresh cannot change, and a better match for what signOut()
// actually does, since its default scope revokes every session that user has.

interface ProfileRow {
  role: AppRole;
  facility_id: string | null;
  active: boolean;
  accepted_at: string | null;
  mfa_enrolled: boolean;
  review_columns: number;
  scan_pages: number[] | null;
  facility: { name: string; active: boolean; scan_pages: number[] | null } | { name: string; active: boolean; scan_pages: number[] | null }[] | null;
}

/**
 * Role, facility and active flag for an ALREADY-VERIFIED user id.
 *
 * Runs under the service role, so the id must come from getUser() and never
 * from anything the caller sent. Same rule as userDisplayName: authority comes
 * from the session or not at all.
 *
 * A missing row is a REFUSAL, not a default. Defaulting to 'reviewer' would turn
 * a half-finished invite — or a stray auth.users row — into an account nobody
 * issued.
 */
async function loadProfile(
  userId: string,
  email: string,
  sessionId: string,
  aal: AuthenticatorAssuranceLevels,
  isRecoveryOrigin: boolean
): Promise<AuthResult> {
  const { data, error } = await supabase()
    .from("profiles")
    .select("role, facility_id, active, accepted_at, mfa_enrolled, review_columns, scan_pages, facility:facilities!facility_id(name, active, scan_pages)")
    .eq("id", userId)
    .maybeSingle();

  // Thrown, not swallowed. A database that cannot answer "what may this person
  // do" must not be treated as having answered "anything they like".
  if (error) throw new Error(`profile lookup for ${userId}: ${error.message}`);
  if (!data) return { ok: false, reason: "no_profile" };

  const row = data as unknown as ProfileRow;
  if (!row.active) return { ok: false, reason: "inactive" };

  // PostgREST returns an embedded to-one as an object, but supabase-js has typed
  // it as an array in some versions. Normalised rather than cast.
  const facility = Array.isArray(row.facility) ? row.facility[0] : row.facility;
  // A deactivated facility takes everyone at it with it. Migration 0030 makes
  // the RLS helpers say the same, so this is the app-side half of one rule.
  if (facility && facility.active === false) return { ok: false, reason: "facility_inactive" };

  return {
    ok: true,
    user: {
      id: userId,
      email,
      role: row.role,
      facilityId: row.facility_id,
      facilityName: facility?.name ?? null,
      mustSetPassword: row.accepted_at === null,
      sessionId,
      aal,
      mfaEnrolled: row.mfa_enrolled,
      isRecoveryOrigin,
      reviewColumns: row.review_columns,
      scanPages: row.scan_pages ?? null,
      facilityScanPages: facility?.scan_pages ?? null,
    },
  };
}

/**
 * The signed-in person, their role and their facility — or why not.
 *
 * Uses getClaims(), NOT getSession(). getSession() reads the JWT straight
 * from the cookie without verifying it, so a forged cookie would pass.
 * getClaims() cryptographically verifies the token — same guarantee getUser()
 * gave, and now Supabase's own recommended method over it — and its claims
 * payload carries `session_id`, which getUser()'s response has no equivalent
 * for. That's the whole reason for the swap: real session grouping in the
 * audit log needs a real, verified session identifier, not one guessed at
 * from request timing.
 *
 * `fresh` skips the cache. Reserved for anything that changes who can do what.
 */
export async function currentSession(opts: { fresh?: boolean } = {}): Promise<AuthResult> {
  const result = await resolveSession(opts);
  // Tells the request's audit context who is acting (lib/auditContext.ts), so
  // a route that records nothing itself still leaves a row naming them.
  if (result.ok) noteAuditActor(result.user);
  return result;
}

async function resolveSession(opts: { fresh?: boolean }): Promise<AuthResult> {
  const cookieStore = await cookies();
  const key = cookieKey(cookieStore.getAll());

  if (key && !opts.fresh) {
    const hit = verifiedSessions.get(key);
    if (hit && Date.now() - hit.at < AUTH_TTL_MS) return hit.result;
  }

  const client = await sessionClient();
  const { data, error } = await client.auth.getClaims();
  if (error || !data?.claims.email) return { ok: false, reason: "signed_out" };
  const { sub: userId, email, session_id: sessionId, aal, amr } = data.claims;
  const isRecoveryOrigin = hasFreshRecoveryOrigin(amr);

  const result = await loadProfile(userId, email, sessionId, aal, isRecoveryOrigin);

  if (key) {
    // Expired entries first, then oldest-first if still over the cap. The old
    // clear-all at 100 entries meant that past ~100 concurrent users every
    // request evicted everyone and paid the round trip again.
    const now = Date.now();
    for (const [k, v] of verifiedSessions) if (now - v.at > AUTH_TTL_MS) verifiedSessions.delete(k);
    while (verifiedSessions.size >= 5000) verifiedSessions.delete(verifiedSessions.keys().next().value as string);
    verifiedSessions.set(key, { userId, result, at: now });
  }
  return result;
}

/** The signed-in user, or null. Prefer currentSession(), which says WHY not. */
export async function currentUser(): Promise<SessionUser | null> {
  const result = await currentSession();
  return result.ok ? result.user : null;
}

function deny(reason: AuthFailure): Response {
  switch (reason) {
    case "signed_out":
      // `code` is what apiClient.ts's parseOrThrow keys on to send the
      // browser to /login rather than surfacing this as a raw error in the
      // UI. Must match proxy.ts's own copy of this response.
      return Response.json({ error: "Not signed in", code: "signed_out" }, { status: 401 });
    case "no_profile":
      // 403, not 401. A 401 sends the proxy's redirect to /login, where they
      // sign in successfully and land straight back here — a loop with no exit
      // and no explanation.
      return Response.json(
        { error: "Your account is not set up. Contact your administrator.", code: "no_profile" },
        { status: 403 }
      );
    case "inactive":
      return Response.json(
        { error: "Your account has been deactivated.", code: "account_inactive" },
        { status: 403 }
      );
    case "facility_inactive":
      return Response.json(
        { error: "This facility is no longer active.", code: "facility_inactive" },
        { status: 403 }
      );
  }
}

const passwordNotSet = () =>
  Response.json(
    { error: "Set a password to finish setting up your account.", code: "password_not_set" },
    { status: 403 }
  );

const mfaChallengeRequired = () =>
  Response.json(
    { error: "Complete your two-factor sign-in to continue.", code: "mfa_challenge_required" },
    { status: 403 }
  );

const mfaEnrollmentRequired = () =>
  Response.json(
    { error: "Set up two-factor authentication to continue.", code: "mfa_enrollment_required" },
    { status: 403 }
  );

/**
 * The "signed in, but not yet fully authorized" gates — shared by
 * requireUser() and requireMinRole() so they can't drift apart. This file's
 * own passwordNotSet() check used to be duplicated between those two
 * functions; the 2FA checks are exactly the kind of security logic the
 * reference app's own postmortem calls out as the one that gets missed when
 * a second copy exists (see lib/mfa.ts and 0021's plan notes). One copy.
 */
function checkGates(user: SessionUser): Response | null {
  if (user.mustSetPassword) return passwordNotSet();
  if (mfaRequired()) {
    if (user.mfaEnrolled && user.aal !== "aal2") return mfaChallengeRequired();
    if (!user.mfaEnrolled && mfaEnrollmentDeadlinePassed()) return mfaEnrollmentRequired();
  }
  return null;
}

/**
 * Guard for API routes. Returns either the user or the Response to send.
 *
 *   const gate = await requireUser();
 *   if (gate instanceof Response) return gate;
 *
 * Shaped this way so a route cannot accidentally proceed after a failed check:
 * forgetting the early return is a type error, not a silent security hole.
 *
 * It now also answers "what may they do", so every existing call site gains role
 * and facility without an edit.
 */
export async function requireUser(): Promise<SessionUser | Response> {
  const result = await currentSession();
  if (!result.ok) return deny(result.reason);
  const blocked = checkGates(result.user);
  return blocked ?? result.user;
}

/**
 * For /api/auth/me and /api/auth/set-password ONLY.
 *
 * An invitee holds a real session before they have a password. Everything else
 * is shut to them — otherwise they work for an hour, the invite token expires,
 * and they can never sign in again to the account they have been using.
 */
export async function requireUserPendingPassword(): Promise<SessionUser | Response> {
  const result = await currentSession();
  return result.ok ? result.user : deny(result.reason);
}

/**
 * For the MFA enroll/challenge/verify routes and sign-out — deliberately
 * reachable at aal1 (you cannot clear a bar you are standing in front of)
 * and even with no factor enrolled yet. Still requires a real password and
 * an active account; only the 2FA gates in checkGates() are skipped.
 */
export async function requireUserAllowAal1(): Promise<SessionUser | Response> {
  const result = await currentSession();
  if (!result.ok) return deny(result.reason);
  if (result.user.mustSetPassword) return passwordNotSet();
  return result.user;
}

/**
 * At least `min`. Same union-return shape as requireUser.
 *
 *   const gate = await requireMinRole("facility_admin");
 *   if (gate instanceof Response) return gate;
 */
export async function requireMinRole(
  min: AppRole,
  opts: { fresh?: boolean } = {}
): Promise<SessionUser | Response> {
  const result = await currentSession({ fresh: opts.fresh });
  if (!result.ok) return deny(result.reason);
  const blocked = checkGates(result.user);
  if (blocked) return blocked;

  if (ROLE_RANK[result.user.role] < ROLE_RANK[min]) {
    // Says nothing about which role was needed, for the same reason
    // /api/auth/signin is identical whether or not the address exists: an error
    // naming the missing privilege is a map of what to go after. That is
    // about the RESPONSE only — requiredRole is safe to keep server-side,
    // where only an admin reading the audit log ever sees it.
    //
    // Logged HERE rather than at each of this function's ~15 call sites: one
    // choke point, so every current and future caller is covered without
    // remembering to add it — the same reasoning checkGates() above gives
    // for not duplicating the password/MFA checks per route.
    recordAccess(result.user, "permission_denied", {
      facilityId: result.user.facilityId,
      details: { reason: "role_too_low", requiredRole: min },
    });
    return Response.json({ error: "Not permitted", code: "forbidden" }, { status: 403 });
  }
  return result.user;
}

/**
 * Manages people inside their own facility. A super_admin outranks it.
 *
 * ALWAYS fresh. This guard fronts the routes that change who can do what, and an
 * administrator demoted thirty seconds ago must not spend the rest of the cache
 * window appointing a replacement. One extra round trip on a route that runs a
 * few times a day is the right price for that.
 */

/** TrueMed staff. Crosses facility boundaries, so never from cache. */
export function requireSuperAdmin(): Promise<SessionUser | Response> {
  return requireMinRole("super_admin", { fresh: true });
}

/**
 * A verified session plus the client its reads must run on.
 *
 * The two travel together and must never be separated: as two arguments it is
 * possible to pass the right user with the wrong client. `read` is cookie-bound
 * and anon-keyed, so row level security applies to every query made through it —
 * a scoped read cannot see another facility even if the query forgets to ask.
 *
 * Only requireScope() produces one, and its return type is `ReadScope |
 * Response`, so forgetting the early return is a type error rather than a silent
 * read across facilities.
 */
export interface ReadScope {
  readonly user: SessionUser;
  readonly read: SupabaseClient;
  /** Null means super_admin: no facility of their own, sees all of them. */
  readonly facilityId: string | null;
  readonly role: AppRole;
}

/**
 * `fresh` reads the profile instead of the cache — for writes that stamp the
 * active facility onto new rows (uploads): a user who just switched facility
 * (migration 0054) must not file an upload under the one they left.
 */
export async function requireScope(opts: { fresh?: boolean } = {}): Promise<ReadScope | Response> {
  const gate = opts.fresh ? await requireMinRole("facility_user", { fresh: true }) : await requireUser();
  if (gate instanceof Response) return gate;

  // profiles_facility_required makes this unreachable from the database side.
  // If it is ever reached the safe answer is nothing, not everything — so it
  // refuses rather than falling through to an unscoped read.
  if (gate.role !== "super_admin" && !gate.facilityId) {
    console.error(`[tenancy] ${gate.email} is ${gate.role} with no facility — denied`);
    recordAccess(gate, "permission_denied", { details: { reason: "no_facility_access" } });
    return Response.json({ error: "No facility access", code: "no_facility" }, { status: 403 });
  }

  return {
    user: gate,
    read: await sessionClient(),
    facilityId: gate.role === "super_admin" ? null : gate.facilityId,
    role: gate.role,
  };
}
