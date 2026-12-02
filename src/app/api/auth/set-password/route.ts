import { withAudit } from "@/lib/withAudit";
import { requireUserPendingPassword, sessionClient, invalidateSession } from "@/lib/auth";
import { stampInviteAccepted } from "@/lib/profiles";
import { recordAccess } from "@/lib/accessLog";
import { adminResetMfa, setMfaEnrolled } from "@/lib/mfa";
import { mfaRequired } from "@/lib/mfaConfig";

/**
 * Sets the password on the CURRENT session. Serves two flows with one route,
 * because both are the same request once a session exists: "prove you hold
 * this email (via the link you just clicked), now set a password."
 *
 *   invite acceptance  — profiles.accepted_at is null. Stamped here, once.
 *   password reset     — accepted_at is already set; nothing else changes.
 *
 * Deliberately requireUserPendingPassword() and not requireUser(): the latter
 * refuses anyone still pending a password, which is precisely who needs this
 * route to work.
 */
async function POST_handler(request: Request) {
  const gate = await requireUserPendingPassword();
  if (gate instanceof Response) return gate;
  // An invited account setting its first password has no second factor yet.
  // Everyone else changing their password must have cleared it: a session
  // that stopped at the MFA prompt was otherwise enough to change the
  // password. Here and not in the gate helper — /api/auth/me shares it and
  // must stay reachable at aal1 to send the person to the verify page.
  //
  // A fresh reset-link session (forgot password) is the exception: the link
  // proves the mailbox, and the reset also removes the old authenticator, so
  // the person sets up 2FA again before reaching the app.
  const forgotPassword = !gate.mustSetPassword && gate.isRecoveryOrigin;
  if (!gate.mustSetPassword && !forgotPassword && gate.mfaEnrolled && gate.aal !== "aal2") {
    return Response.json({ error: "Complete your two-factor sign-in first.", code: "mfa_challenge_required" }, { status: 403 });
  }

  const body = (await request.json().catch(() => ({}))) as { password?: string };
  const password = body.password ?? "";

  if (password.length < 12) {
    return Response.json({ error: "Use at least 12 characters." }, { status: 400 });
  }

  // Factors go first: Supabase may refuse a password change from an aal1
  // session while a verified factor is still on the account.
  if (forgotPassword && gate.mfaEnrolled) {
    try {
      await adminResetMfa(gate.id);
      await setMfaEnrolled(gate.id, false);
    } catch (err) {
      console.error(`[auth] reset-link 2FA removal failed for ${gate.email}: ${err instanceof Error ? err.message : err}`);
      return Response.json({ error: "Could not reset your password. Try again, or ask an administrator." }, { status: 502 });
    }
    recordAccess(gate, "reset_mfa", { targetUserId: gate.id, targetEmail: gate.email, facilityId: gate.facilityId });
  }

  const client = await sessionClient();
  const { error } = await client.auth.updateUser({ password });
  if (error) {
    // Surfaced verbatim, unlike sign-in's deliberately vague message: this is
    // about the password the caller just typed (too short, found in a breach),
    // not about whether someone else's account exists.
    console.warn(`[auth] set-password failed for ${gate.email}: ${error.message}`);
    return Response.json({ error: error.message }, { status: 400 });
  }

  const firstTime = gate.mustSetPassword;
  if (firstTime) {
    // Never blocks the response — see accessLog.ts's own reasoning: an audit
    // or bookkeeping write that can fail the request it is recording is worse
    // than one that might occasionally miss.
    await stampInviteAccepted(gate.id).catch((err) =>
      console.error(`[auth] could not stamp acceptance for ${gate.email}: ${err instanceof Error ? err.message : err}`)
    );
  }

  // Without this the 60s session cache still answers mustSetPassword from
  // before the update, and an invitee who just finished setup would bounce
  // straight back to /accept-invite for up to a minute.
  invalidateSession(gate.id);

  recordAccess(gate, firstTime ? "accept_invite" : "password_changed", { facilityId: gate.facilityId });

  // Straight to 2FA setup: sending an aal1 session to "/" bounces it back to
  // the login page, which reads as the reset having done nothing.
  return Response.json({ ok: true, next: forgotPassword && mfaRequired() ? "/mfa-enroll" : "/" });
}

export const POST = withAudit("/api/auth/set-password", POST_handler);
