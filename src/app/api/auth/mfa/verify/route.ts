import { withAudit } from "@/lib/withAudit";
import { invalidateSession, requireUserAllowAal1, sessionClient } from "@/lib/auth";
import { verifyTotp, setMfaEnrolled, mfaVerifyLocked, recordMfaVerifyFailure, clearMfaVerifyAttempts } from "@/lib/mfa";
import { recordAccess } from "@/lib/accessLog";

/**
 * Verifies a 6-digit TOTP code — used for BOTH the enrollment's first
 * verify and every later sign-in challenge; Supabase's challengeAndVerify()
 * is the identical operation either way, and re-issues the CURRENT session
 * at aal2 on success. The only difference is what happens after: a factor
 * that was unverified until this call succeeded means this is enrollment
 * completing, not a routine challenge, so profiles.mfa_enrolled flips on
 * and the event is logged — a routine daily challenge is not separately
 * logged, to avoid a noisy duplicate of the sign_in row already covering it.
 *
 * Rate-limited per ACCOUNT (lib/mfa.ts) — not per IP, the gap the reference
 * app's own security report flagged in its equivalent endpoint.
 */
async function POST_handler(request: Request) {
  const gate = await requireUserAllowAal1();
  if (gate instanceof Response) return gate;

  if (await mfaVerifyLocked(gate.id)) {
    return Response.json(
      { error: "Too many incorrect codes. Try again in a few minutes.", code: "mfa_locked" },
      { status: 429 }
    );
  }

  const body = (await request.json().catch(() => ({}))) as { factorId?: string; code?: string };
  if (!body.factorId || !body.code) {
    return Response.json({ error: "factorId and code are required" }, { status: 400 });
  }

  const client = await sessionClient();
  const wasAlreadyEnrolled = gate.mfaEnrolled;

  try {
    await verifyTotp(client, body.factorId, body.code);
  } catch {
    // Never echoes the underlying Supabase error text: it can distinguish
    // "wrong code" from "expired factor" from "rate limited server-side",
    // and none of that distinction is this endpoint's to hand an attacker —
    // same "one message regardless of why" rule /api/auth/signin follows.
    await recordMfaVerifyFailure(gate.id);
    return Response.json({ error: "Incorrect code", code: "mfa_incorrect_code" }, { status: 401 });
  }

  await clearMfaVerifyAttempts(gate.id);

  // Written unconditionally: the cached flag can lag the truth (a reset that
  // half-completed, a factor verified elsewhere), and a successful verify is
  // proof positive. The event is logged only when it was enrollment.
  await setMfaEnrolled(gate.id, true);
  // The session just changed aal; the cached copy still says aal1.
  invalidateSession(gate.id);
  if (!wasAlreadyEnrolled) {
    recordAccess(gate, "enroll_mfa", { facilityId: gate.facilityId });
  }

  return Response.json({ ok: true });
}

export const POST = withAudit("/api/auth/mfa/verify", POST_handler);
