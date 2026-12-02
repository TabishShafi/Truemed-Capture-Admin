import { withAudit } from "@/lib/withAudit";
import { sessionClient } from "@/lib/auth";
import { getProfile } from "@/lib/profiles";
import { canUseAdmin } from "@/lib/roles";
import { getFacility } from "@/lib/facilities";
import { clientIp, recordAccess } from "@/lib/accessLog";
import { clearLoginFailures, isLoginLocked, recordLoginFailure } from "@/lib/loginThrottle";
import { mfaEnrollmentDeadlinePassed, mfaRequired } from "@/lib/mfaConfig";

const EMAIL_RE = /^[^\s@]+@[^\s@]+\.[^\s@]+$/;

/**
 * Email + password sign-in. The ONLY way into this application.
 *
 * There is deliberately no sign-up route. Accounts are created by an operator
 * running scripts/create-user.ts, because a self-service registration form on
 * a system holding patient data means anyone who reaches the page can mint
 * themselves access to it.
 */
async function POST_handler(request: Request) {
  const body = (await request.json().catch(() => ({}))) as { email?: unknown; password?: unknown };

  // Trust boundary: both must be strings of sane size before anything reads
  // them. A 10 MB "email" used to reach Supabase and the audit log verbatim.
  if (typeof body.email !== "string" || typeof body.password !== "string") {
    return Response.json({ error: "Email and password are required" }, { status: 400 });
  }
  const email = body.email.trim().toLowerCase().slice(0, 320);
  if (!EMAIL_RE.test(email) || body.password.length === 0 || body.password.length > 1024) {
    return Response.json({ error: "Email and password are required" }, { status: 400 });
  }

  const ip = clientIp(request.headers);
  if (await isLoginLocked(email, ip)) {
    recordAccess({ id: null, email }, "sign_in_failed", { details: { reason: "locked" } });
    return Response.json({ error: "Too many attempts — try again in a few minutes" }, { status: 429 });
  }

  const supabase = await sessionClient();
  const { data, error } = await supabase.auth.signInWithPassword({ email, password: body.password });

  if (error || !data.session || !data.user.email) {
    // Deliberately vague, and identical whether the email exists or not.
    // "No account with that email" tells an attacker which addresses are worth
    // attacking. That vagueness is about this RESPONSE only — the attempt is
    // still worth a durable row, not just a server log line nobody reviews.
    // The attacker never sees this happen; only an admin reading the audit
    // log does. id: null because no account was verified — real or not, this
    // route never learns which.
    console.warn(`[auth] failed sign-in attempt for ${email}`);
    await recordLoginFailure(email, ip);
    recordAccess({ id: null, email }, "sign_in_failed");
    return Response.json({ error: "Incorrect email or password" }, { status: 401 });
  }
  await clearLoginFailures(email, ip);

  // The actor here is the raw sign-in response, not a SessionUser — no
  // profile has been loaded yet. session_id comes from the JWT that was JUST
  // issued, the same verified extraction currentSession() uses — see
  // lib/auth.ts. The facility is looked up so the row is visible to that
  // facility's administrator; a null facility is visible only to super_admin.
  const [{ data: claims }, profile] = await Promise.all([
    supabase.auth.getClaims(data.session.access_token),
    getProfile(data.user.id).catch(() => undefined),
  ]);

  // A deactivated account (or one at a deactivated facility) has the right
  // password and no access. Refused HERE, with the session it was just given
  // torn down.
  const facilityActive = profile?.facilityId ? (await getFacility(profile.facilityId).catch(() => undefined))?.active !== false : true;
  if (!profile || !profile.active || !facilityActive || !canUseAdmin(profile.role)) {
    await supabase.auth.signOut();
    recordAccess({ id: data.user.id, email: data.user.email }, "sign_in_failed", {
      facilityId: profile?.facilityId ?? null,
      details: { reason: !profile ? "no_profile" : !profile.active ? "inactive" : !facilityActive ? "facility_inactive" : "role_too_low" },
    });
    // The SAME answer a wrong password gets. A distinct 403 here said "that
    // password is correct" about accounts that cannot sign in, which is all
    // someone replaying a breach list needs. The real reason is in the audit
    // row above, where only an administrator reads it.
    return Response.json({ error: "Incorrect email or password" }, { status: 401 });
  }

  recordAccess({ id: data.user.id, email: data.user.email }, "sign_in", {
    sessionId: claims?.claims.session_id ?? null,
    facilityId: profile?.facilityId ?? null,
  });

  // Where this sign-in continues. The login page goes there directly, and it
  // is the ONLY way onto the MFA pages: any other page load with the second
  // factor still pending is sent back to the login screen by the proxy.
  const mfa = !mfaRequired() ? null : profile.mfaEnrolled ? "verify" : mfaEnrollmentDeadlinePassed() ? "enroll" : null;
  return Response.json({ ok: true, mfa });
}

export const POST = withAudit("/api/auth/signin", POST_handler);
