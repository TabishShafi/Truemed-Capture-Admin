import { withAudit } from "@/lib/withAudit";
import { invalidateSession, requireUserAllowAal1, isRecoveryOriginSession, sessionClient } from "@/lib/auth";
import { listVerifiedTotpFactors, unenrollFactor, setMfaEnrolled } from "@/lib/mfa";
import { recordAccess } from "@/lib/accessLog";

/**
 * Self-service "I lost my authenticator" reset. This is the exact endpoint
 * class the reference app's AUTHZ-VULN-09/18/19 broke: a reset/strip-factor
 * route that accepted any valid token regardless of how it was obtained,
 * letting an attacker holding a captured pre-MFA token delete a victim's
 * factor before they ever finished enrolling. The fix there — and here — is
 * requiring proof the CURRENT session was established by clicking a
 * recovery-email link, not merely that it's a valid session. A plain
 * password-login session, aal1 or aal2, is refused: only a session that
 * went through /auth/confirm's verifyOtp({type:"recovery"}) qualifies.
 */
async function POST_handler() {
  const gate = await requireUserAllowAal1();
  if (gate instanceof Response) return gate;

  if (!isRecoveryOriginSession(gate)) {
    return Response.json(
      { error: "Reset your password first, then use the link in that email to reset two-factor authentication.", code: "recovery_session_required" },
      { status: 403 }
    );
  }

  const client = await sessionClient();
  try {
    const factors = await listVerifiedTotpFactors(client);
    for (const factor of factors) {
      await unenrollFactor(client, factor.id);
    }
  } catch (err) {
    // Supabase refuses to unenroll a verified factor from an aal1 session
    // ("insufficient_aal"). That is the right answer — the recovery link
    // proves the mailbox, not the authenticator — and the way out is an
    // administrator. Logged as a refusal so the attempt is visible.
    const message = err instanceof Error ? err.message : String(err);
    console.warn(`[mfa] self-service reset refused for ${gate.email}: ${message}`);
    recordAccess(gate, "permission_denied", { facilityId: gate.facilityId, details: { reason: "mfa_reset_refused" } });
    return Response.json(
      { error: "Two-factor reset needs an administrator — contact yours.", code: "admin_reset_required" },
      { status: 403 }
    );
  }

  await setMfaEnrolled(gate.id, false);
  // The cached session still says mfaEnrolled=true.
  invalidateSession(gate.id);
  recordAccess(gate, "reset_mfa", { targetUserId: gate.id, targetEmail: gate.email, facilityId: gate.facilityId });

  return Response.json({ ok: true });
}

export const POST = withAudit("/api/auth/mfa/reset", POST_handler);
