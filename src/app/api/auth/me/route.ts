import { withAudit } from "@/lib/withAudit";
import { requireUserPendingPassword, userDisplayName, mfaRequired, mfaEnrollmentDeadlinePassed } from "@/lib/auth";
import { touchLastSeen } from "@/lib/profiles";
import { allowedFacilities } from "@/lib/userFacilities";

/**
 * Who is signed in, and what they may do. Returns 401 when nobody is.
 *
 * Uses requireUserPendingPassword rather than requireUser, on purpose: an
 * invitee holds a real session before they have a password, and THIS is the
 * channel that tells the client to send them to /accept-invite. Refusing them
 * here would leave the browser with a valid session and no idea what to do with
 * it — which looks like a broken app rather than an unfinished signup.
 *
 * `role` and `facilityId` are here for RENDERING only. Nothing the browser is
 * told is a permission: it decides which controls to draw, and every privileged
 * action is re-checked server-side by requireMinRole(). A capability that exists
 * only as a hidden button is not guarded.
 */
async function GET_handler() {
  const gate = await requireUserPendingPassword();
  if (gate instanceof Response) return gate;

  // Fire-and-forget: this is the only request every signed-in session makes
  // on every page load, which makes it the cheapest place to answer "is
  // anyone using this account" for the admin user list — without adding a
  // write to any path that isn't already happening.
  touchLastSeen(gate.id);

  // Mirrors checkGates() (lib/auth.ts) as booleans instead of a 403 — this
  // route is reachable specifically so a client that WOULD be blocked can
  // find out why and where to go, the same reason mustSetPassword is here
  // rather than only surfacing as a 403 from other routes.
  const mustVerifyMfa = mfaRequired() && gate.mfaEnrolled && gate.aal !== "aal2";
  const mustEnrollMfa = mfaRequired() && !gate.mfaEnrolled && mfaEnrollmentDeadlinePassed();

  // More than one means the client offers the facility picker (migration 0054).
  const facilityCount =
    gate.role === "super_admin" || gate.mustSetPassword ? 0 : (await allowedFacilities(gate.id, gate.facilityId).catch(() => [])).length;

  return Response.json({
    id: gate.id,
    email: gate.email,
    displayName: userDisplayName(gate),
    role: gate.role,
    facilityId: gate.facilityId,
    facilityName: gate.facilityName,
    facilityCount,
    mustSetPassword: gate.mustSetPassword,
    mustVerifyMfa,
    mustEnrollMfa,
    // Lets /mfa-verify decide whether to offer "reset two-factor" (only
    // works from a recovery-origin session — see isRecoveryOriginSession())
    // or point elsewhere to get one. Not a secret: it says how THIS session
    // was established, nothing about the account beyond that.
    isRecoveryOrigin: gate.isRecoveryOrigin,
    // Not a secret — it's a label off a JWT the browser already holds in its
    // own cookies. Lets a viewer cross-reference "am I this row in the audit
    // log's Sessions view" directly, without a database console.
    sessionId: gate.sessionId,
    reviewColumns: gate.reviewColumns,
    scanPages: gate.scanPages,
    facilityScanPages: gate.facilityScanPages,
  });
}

export const GET = withAudit("/api/auth/me", GET_handler);
