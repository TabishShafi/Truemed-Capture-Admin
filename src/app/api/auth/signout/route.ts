import { withAudit } from "@/lib/withAudit";
import { sessionClient, currentSession, invalidateSession } from "@/lib/auth";
import { recordAccess } from "@/lib/accessLog";

async function POST_handler(request: Request) {
  // A form post from apiClient.ts signOut() (a navigation, see there). Only
  // this site's own pages may sign someone out: another site posting here is
  // sent to /login without touching the session.
  const site = request.headers.get("sec-fetch-site");
  if (site && site !== "same-origin") return new Response(null, { status: 303, headers: { Location: "/login" } });
  const form = await request.formData().catch(() => null);
  const idle = form?.get("reason") === "idle";

  const startedAt = Date.now();
  // Captured BEFORE signOut() invalidates the session — same "log first,
  // because afterwards there is nothing left to name" rule the bulk-delete
  // route follows. A call with no session to close (already signed out,
  // expired) has nothing worth logging, so it's skipped rather than writing
  // a row with no real actor.
  const result = await currentSession();
  if (result.ok) recordAccess(result.user, "sign_out", { facilityId: result.user.facilityId });

  const supabase = await sessionClient();
  await supabase.auth.signOut();

  // Drops this user's entries from currentSession()'s 60s cache, which would
  // otherwise keep answering "signed in" in-process for the rest of that
  // window against a cookie that may have been captured.
  //
  // Keyed on the USER ID, deliberately, and so safe to run at any point in
  // this handler. The obvious alternative — look up the caller's own entry by
  // re-reading their cookies — cannot work here: currentSession() above may
  // have refreshed the token and rewritten those cookies, so re-reading them
  // yields a key matching nothing. Ordering bugs of that kind fail silently
  // and only when a refresh happened to be due.
  //
  // Dropping ALL of this user's entries rather than just this session's also
  // matches what just happened server-side: signOut() defaults to
  // scope: 'global', which revokes every session they have.
  if (result.ok) invalidateSession(result.user.id);
  console.log(`[signout] server side took ${Date.now() - startedAt}ms${result.ok ? "" : " (no session to close)"}`);
  // Storage and the HTTP cache — the page images, which are patient
  // documents — are cleared by the login page as it appears, via
  // /api/auth/clear-cache. Clearing on THIS response made the browser hold
  // the navigation until it had finished, and the reviewer sat on
  // "Signing out…" for all of it.
  // A relative Location: behind the load balancer request.url carries the
  // container's internal host, which the browser cannot reach.
  return new Response(null, {
    status: 303,
    // No Clear-Site-Data here: Chrome holds a navigation until the clearing
    // finishes, which is what made this slow. The login page clears storage
    // and cache as it appears (api/auth/clear-cache).
    headers: { Location: idle ? "/login?reason=idle" : "/login" },
  });
}

export const POST = withAudit("/api/auth/signout", POST_handler);
