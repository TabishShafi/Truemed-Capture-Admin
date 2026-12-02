// Runs before every request. Signed out means nothing is reachable.
//
// Next 16 renamed middleware to proxy; the behaviour is the same. Its own
// documentation is explicit that this is for OPTIMISTIC checks, not session
// management — so this is the first of two layers, not the only one. Every API
// route also calls requireUser() (see lib/auth.ts). Either alone would leave a
// gap: the proxy can be bypassed by a route it doesn't match, and a route-level
// check alone would render a page shell to a signed-out visitor before failing.
//
// It also refreshes the auth cookie on each request, which is what keeps a
// session alive across navigations.

import { createServerClient } from "@supabase/ssr";
import { NextResponse, type NextRequest } from "next/server";
import { mfaRequired, mfaEnrollmentDeadlinePassed } from "./lib/mfaConfig";
import { cookieKey } from "./lib/authCookies";

/** Reachable signed out. Everything not on this list requires a session. */
const PUBLIC_PATHS = [
  "/login",
  "/api/auth/signin",
  "/api/auth/clear-cache",
  // A navigation now (apiClient.ts signOut): with an already-expired session
  // the proxy's 401 JSON would be the page the browser shows. The route only
  // ever ENDS a session, and refuses other sites' posts.
  "/api/auth/signout",
  "/api/health",
  // Asking for a reset link. Necessarily reachable signed out — that is the
  // entire situation it exists for.
  "/forgot-password",
  "/api/auth/forgot-password",
  // Where every emailed link (invite AND recovery) lands. Not authenticated
  // and not unguarded: the single-use token_hash in the query string IS the
  // credential, and the route's only job is to exchange it for a session.
  // Everything downstream of it (/accept-invite, /reset-password,
  // /api/auth/set-password) is reached WITH that session and stays protected —
  // do not add them here too. And do not shorten this to "/auth": isPublic()
  // below matches on a path PREFIX, so that would make every future route
  // under /auth/* public by default, the exact inversion of what the broad
  // proxy matcher further down exists to guarantee.
  "/auth/confirm",
];

function isPublic(pathname: string): boolean {
  return PUBLIC_PATHS.some((p) => pathname === p || pathname.startsWith(`${p}/`));
}

/**
 * Page routes the 2FA redirect below must never bounce away from: the two
 * MFA pages themselves (obviously), and the two steps of the invite/recovery
 * password flow. A brand-new invitee's session is aal1 with no factor and no
 * password yet — proxy has no cheap way to tell that apart from "enrolled but
 * hasn't challenged" (see the comment below), so without this exemption a
 * past-deadline redirect could bounce them to /mfa-enroll before they have
 * ever set a password, which then 403s (requireUserAllowAal1 still enforces
 * password-first). Not a security gap either way — requireUser()'s own gate
 * order is unaffected — just a confusing dead end this avoids.
 */
const MFA_REDIRECT_EXEMPT = ["/mfa-enroll", "/mfa-verify", "/accept-invite", "/reset-password"];

function isMfaRedirectExempt(pathname: string): boolean {
  return MFA_REDIRECT_EXEMPT.some((p) => pathname === p || pathname.startsWith(`${p}/`));
}

/**
 * getUser() verdicts, briefly.
 *
 * getUser() below is a network round trip to Supabase Auth — 380-1100ms
 * measured here — and it was being paid on EVERY request. One admin screen
 * opening fires seven, so the cost landed seven times before anything
 * rendered. This collapses a burst like that into one real check.
 *
 * Ten seconds, not the sixty lib/auth.ts allows its own cache, because this
 * one guards a different question. That cache answers "what may this person
 * do", backed by a profiles row. This answers "is this session still alive at
 * all", which is the only thing that notices a session revoked elsewhere.
 *
 * Keyed on the cookie VALUE, which is what makes it safe:
 *
 *   - a signed-out browser sends no auth cookie, so the key is empty and the
 *     cache is skipped entirely — it can never answer for a session that has
 *     been signed out normally;
 *   - an edited or forged cookie is a different key, so it cannot reach an
 *     entry a genuine verified cookie created.
 *
 * Sign-out turns the person's entries into refusals (forgetVerdicts, called below as the
 * sign-out request passes through — proxy and route handlers are bundled
 * separately in Next 16, so the route itself cannot reach this map). Without
 * that, a cookie CAPTURED before sign-out and replayed afterwards stayed
 * accepted here for the rest of the window.
 *
 * shortcut: per process. Another instance that never saw the sign-out still
 * answers from its own entry for up to the TTL (2s on /api/admin/*); a shared
 * session denylist is the upgrade if that window ever matters.
 *
 * Failures are cached too, for the reason lib/auth.ts gives for doing the
 * same — otherwise a signed-out browser polling the queue pays the full round
 * trip every 2.5 seconds, forever.
 */
const VERDICT_TTL_MS = 10_000;
/** Enough to collapse one admin screen's burst of calls into a single check. */
const ADMIN_VERDICT_TTL_MS = 2_000;
const verdicts = new Map<string, { signedIn: boolean; userId: string | null; at: number }>();

function cachedVerdict(key: string, ttl: number): boolean | null {
  const hit = verdicts.get(key);
  if (!hit || Date.now() - hit.at >= ttl) return null;
  return hit.signedIn;
}

/**
 * Answers "signed out" for this cookie, and for every other cached cookie of
 * the same person, for one TTL.
 *
 * A refusal rather than a deletion: the route takes a few hundred ms to
 * revoke the session, and a replay landing in that gap would otherwise be
 * verified as still valid and cached as signed in for a fresh ten seconds.
 * By person, not just by cookie: sign-out revokes ALL their sessions, and a
 * captured cookie may predate a token refresh and so carry a different key.
 */
function forgetVerdicts(key: string): void {
  if (!key) return;
  const userId = verdicts.get(key)?.userId ?? null;
  const at = Date.now();
  verdicts.set(key, { signedIn: false, userId, at });
  if (!userId) return;
  for (const [k, v] of verdicts) if (v.userId === userId) verdicts.set(k, { signedIn: false, userId, at });
}

function rememberVerdict(key: string, signedIn: boolean, userId: string | null): void {
  // Opportunistic cleanup, same shape lib/accessLog.ts's seenRecently uses —
  // this map would otherwise grow for the life of the process.
  if (verdicts.size > 500) {
    const now = Date.now();
    for (const [k, v] of verdicts) if (now - v.at >= VERDICT_TTL_MS) verdicts.delete(k);
  }
  verdicts.set(key, { signedIn, userId, at: Date.now() });
}

export async function proxy(request: NextRequest) {
  const { pathname } = request.nextUrl;

  // Sign-out is handed straight through, before a Supabase client exists on
  // this request at all.
  //
  // Everything below this line can WRITE auth cookies: reading the session
  // refreshes an access token that is within its 90s expiry margin, and the
  // refreshed tokens are set on this response. On any other request that is
  // exactly what keeps a session alive. On THIS one it is a second writer
  // racing the only route whose entire purpose is to delete those same
  // cookies — and if the proxy's refreshed values land after the route's
  // deletions, the browser keeps a live session through a sign-out.
  //
  // Not in PUBLIC_PATHS: that list only decides who gets redirected to
  // /login, and sign-out legitimately runs with a session. The route itself
  // handles an absent one, so nothing is lost by skipping the check here.
  if (pathname === "/api/auth/signout") {
    // The session is about to be revoked; stop answering for it from cache.
    // Skipped for another site's post, which the route refuses to act on.
    const site = request.headers.get("sec-fetch-site");
    if (!site || site === "same-origin") forgetVerdicts(cookieKey(request.cookies.getAll()));
    return NextResponse.next({ request });
  }

  // The response is created up front so Supabase can write refreshed auth
  // cookies onto it. Returning a different response object would drop them and
  // silently sign the user out mid-session.
  let response = NextResponse.next({ request });

  const supabase = createServerClient(
    process.env.SUPABASE_URL!,
    process.env.SUPABASE_ANON_KEY!,
    {
      // Same attributes as lib/auth.ts's SESSION_COOKIE_OPTIONS — inlined
      // because auth.ts is server-only and the proxy cannot import it.
      cookieOptions: { name: "sb-truemed-admin-auth-token", httpOnly: true, secure: process.env.NODE_ENV === "production", sameSite: "lax", path: "/", maxAge: 12 * 60 * 60 },
      cookies: {
        getAll: () => request.cookies.getAll(),
        setAll: (toSet) => {
          for (const { name, value } of toSet) request.cookies.set(name, value);
          response = NextResponse.next({ request });
          for (const { name, value, options } of toSet) response.cookies.set(name, value, options);
        },
      },
    }
  );

  // getUser() validates the token; getSession() would trust the cookie as-is.
  //
  // DO NOT "optimise" this to getClaims(). It was tried, and it broke sign
  // out. The two are not interchangeable here, and the difference is not
  // about verification strength — both verify cryptographically:
  //
  //   getClaims() checks the JWT's SIGNATURE and EXPIRY, locally, against a
  //   cached JWKS. It is much faster and that is exactly why lib/auth.ts uses
  //   it. What it cannot see is REVOCATION: a session signed out a second ago
  //   still carries a perfectly valid, unexpired, correctly-signed access
  //   token, and stays "valid" locally for the rest of that token's lifetime.
  //
  //   getUser() asks the Auth server, which knows the session is gone. That
  //   round trip IS the check, and it buys the one thing this file has to get
  //   right: that signing out signs you out. It does one thing more, easy to
  //   miss — on a session-missing answer auth-js drops the session, which
  //   @supabase/ssr turns into cookie-DELETION headers on this response. So
  //   this call also REPAIRS a browser still holding cookies for a dead
  //   session. Losing that quietly was half of why the getClaims() attempt
  //   went wrong.
  //
  // lib/auth.ts can afford getClaims() because a route's job is "who is this
  // and what may they do", answered against a profiles row that catches
  // deactivation. This file's job is "is this session still a session at
  // all", and only the Auth server can answer that.
  //
  // The cost is dealt with by caching the VERDICT for 10s rather than by
  // asking a cheaper question — see the `verdicts` map above for why keying
  // that on the cookie is safe. One side effect worth knowing: a cache hit
  // skips getUser(), and so also skips the token refresh it would have
  // triggered. That defers a refresh by at most the 10s window against a 90s
  // expiry margin, so there is room to spare — but it is the thing to
  // re-check if either number is ever tuned.
  //
  // An empty key means no auth cookie was sent at all. That is not cached and
  // does not need to be: getUser() answers it from memory, no round trip.
  const key = cookieKey(request.cookies.getAll());
  const cached = key ? cachedVerdict(key, pathname.startsWith("/api/admin/") ? ADMIN_VERDICT_TTL_MS : VERDICT_TTL_MS) : null;

  let signedIn: boolean;
  if (cached !== null) {
    signedIn = cached;
  } else {
    const { data } = await supabase.auth.getUser();
    signedIn = Boolean(data.user);
    if (key) rememberVerdict(key, signedIn, data.user?.id ?? null);
  }

  if (!signedIn && !isPublic(pathname)) {
    // An API call gets a status it can act on. Redirecting it to an HTML login
    // page would surface as a JSON parse error in the client, which is a
    // confusing way to say "your session expired".
    if (pathname.startsWith("/api/")) {
      // `code` is what apiClient.ts's parseOrThrow keys on to send the
      // browser to /login instead of surfacing this as a raw error. It must
      // match lib/auth.ts's deny("signed_out") — the other half of this
      // exact response, returned when a route is reached without the proxy.
      return Response.json({ error: "Not signed in", code: "signed_out" }, { status: 401 });
    }

    const login = new URL("/login", request.url);
    // Preserve where they were headed so signing in resumes it.
    if (pathname !== "/") login.searchParams.set("next", pathname);
    return NextResponse.redirect(login);
  }

  // A session that stopped at the second factor. Someone who signed in and
  // walked away from the MFA prompt, then comes back to any page, starts
  // over at the login screen — the MFA pages are reached only in the
  // continuous flow the login page itself drives (see its submit handler).
  // Cheap: getClaims() is a local signature check, and only when 2FA is on.
  const mfaPending =
    signedIn && mfaRequired() && (await supabase.auth.getClaims()).data?.claims.aal !== "aal2";

  // Already signed in and staring at the login page — send them onward.
  if (signedIn && pathname === "/login" && !mfaPending) {
    return NextResponse.redirect(new URL("/", request.url));
  }

  // Optimistic 2FA redirect for PAGE requests only — UX, not the boundary.
  // requireUser() (lib/auth.ts) is what actually enforces this on every API
  // call regardless of what happens here; an API request that reaches this
  // point signed in but under-authenticated gets its normal 403 from the
  // route itself, not intercepted here.
  //
  // The condition is deliberately narrow: whether an ENROLLED user has
  // cleared today's challenge can't be told apart, at this layer, from a
  // grace-period user who hasn't enrolled yet — that distinction needs a
  // profiles read, and proxy runs on every request, so it never reads the
  // database (see supabase.ts's own cost notes). Once the enrollment
  // deadline has passed, though, that ambiguity stops mattering: EVERY aal1
  // session needs to land on SOME 2FA page before reaching the app, so this
  // redirect is safe without a database read. Before the deadline, an
  // enrolled-but-unchallenged user is instead caught by the app shells
  // themselves (CaptureApp.tsx / AdminApp.tsx), which already fetch
  // /api/auth/me — the one place that DOES read profiles.mfa_enrolled — on
  // every load.
  if (
    mfaPending &&
    !pathname.startsWith("/api/") &&
    pathname !== "/login" &&
    mfaEnrollmentDeadlinePassed() &&
    !isMfaRedirectExempt(pathname)
  ) {
    const target = new URL("/login", request.url);
    if (pathname !== "/") target.searchParams.set("next", pathname);
    return NextResponse.redirect(target);
  }

  return response;
}

export const config = {
  /**
   * Everything except Next's own static output.
   *
   * Deliberately broad: the requirement is that no route is reachable signed
   * out, so the matcher excludes only assets that carry no data. Anything new
   * added to the app is protected by default rather than needing to be
   * remembered — a list of protected paths would eventually miss one.
   *
   * `missing` skips PREFETCHES, and only prefetches. Next's router prefetches
   * routes the person has not asked for yet and may never visit, and each one
   * was paying for the full getUser() round trip below. Nothing is exposed by
   * letting them through: a prefetch renders no data on its own, every API
   * route re-checks with requireUser(), and the app shells fetch
   * /api/auth/me before drawing anything. The header form is the only way to
   * do this — Next strips these headers from `request.headers`, so the same
   * test cannot be written inside proxy() itself.
   *
   * Real navigations, RSC payload requests and every /api/* call carry no
   * prefetch header and so are still matched, unchanged.
   */
  matcher: [
    {
      source: "/((?!_next/static|_next/image|favicon.ico|.*\\.(?:png|jpg|jpeg|gif|svg|ico|webp)$).*)",
      missing: [
        { type: "header", key: "next-router-prefetch" },
        { type: "header", key: "purpose", value: "prefetch" },
      ],
    },
  ],
};
