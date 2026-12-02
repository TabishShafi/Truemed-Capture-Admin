import { withAudit } from "@/lib/withAudit";
import { requireUserAllowAal1, sessionClient } from "@/lib/auth";
import { enrollTotp, listVerifiedTotpFactors } from "@/lib/mfa";

/**
 * The account's existing verified factor, if any. Used by /mfa-verify —
 * challengeAndVerify() needs a factorId to check a code against, and that
 * page only ever runs for an account that's already enrolled (mustVerifyMfa),
 * so there's normally exactly one. Reachable at aal1 for the same reason POST
 * below is: this IS the aal1-to-aal2 path.
 */
async function GET_handler() {
  const gate = await requireUserAllowAal1();
  if (gate instanceof Response) return gate;

  const client = await sessionClient();
  const factors = await listVerifiedTotpFactors(client);
  return Response.json({ factorId: factors[0]?.id ?? null });
}

/**
 * Starts TOTP enrollment. Reachable at aal1 deliberately — see
 * requireUserAllowAal1()'s own doc comment — since nobody can be aal2
 * before they've enrolled a first factor.
 *
 * Returns the QR code and manual-entry secret; nothing is persisted to this
 * app's own schema. The factor stays UNVERIFIED until POST /api/auth/mfa/verify
 * succeeds — see enrollTotp()'s handling of a retried, still-unverified
 * enrollment.
 */
async function POST_handler() {
  const gate = await requireUserAllowAal1();
  if (gate instanceof Response) return gate;

  // An account that already has a verified factor must clear it before it
  // can add another. Otherwise a password alone was enough to enroll a
  // second authenticator and walk straight through the 2FA gate with it.
  if (gate.mfaEnrolled && gate.aal !== "aal2") {
    return Response.json(
      { error: "Complete your two-factor sign-in first.", code: "mfa_challenge_required" },
      { status: 403 }
    );
  }

  const client = await sessionClient();
  let data;
  try {
    data = await enrollTotp(client);
  } catch (err) {
    return Response.json({ error: err instanceof Error ? err.message : String(err) }, { status: 502 });
  }

  if (data.type !== "totp") {
    // Cannot happen given factorType: "totp" above — narrows the union for
    // the response shape below rather than asserting past it.
    return Response.json({ error: "Unexpected factor type" }, { status: 500 });
  }

  return Response.json({
    factorId: data.id,
    qrCode: data.totp.qr_code,
    secret: data.totp.secret,
    uri: data.totp.uri,
  });
}

export const GET = withAudit("/api/auth/mfa/enroll", GET_handler);
export const POST = withAudit("/api/auth/mfa/enroll", POST_handler);
