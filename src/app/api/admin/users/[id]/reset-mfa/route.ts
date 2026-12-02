import { withAudit } from "@/lib/withAudit";
import { invalidateSession, requireSuperAdmin } from "@/lib/auth";
import { getProfile } from "@/lib/profiles";
import { PEER_ADMIN_DENIED, whyCannotAct } from "@/lib/roles";
import { adminResetMfa, setMfaEnrolled } from "@/lib/mfa";
import { recordAccess } from "@/lib/accessLog";

/**
 * Admin-assisted MFA reset — for a user who lost their authenticator AND
 * can't complete the self-service recovery-email flow (api/auth/mfa/reset)
 * themselves, e.g. no access to their inbox. Gated the same way every other
 * admin action on another user's account is (requireSuperAdmin() +
 * whyCannotAct()) — no new authorization pattern needed here, unlike the
 * self-service route, which had to invent isRecoveryOriginSession() because
 * it has no admin session to lean on.
 *
 * Delegates to adminResetMfa() (lib/mfa.ts), which uses the service-role
 * admin.mfa API rather than the caller's own session client: an admin's
 * session can enroll/verify/unenroll only ITS OWN factors — Supabase's MFA
 * API has no notion of "manage someone else's factor" on a user session, by
 * design. Route handlers can't reach the service-role client directly (see
 * @/lib/supabase's restricted-import lint rule), hence the indirection.
 */
async function POST_handler(request: Request, ctx: RouteContext<"/api/admin/users/[id]/reset-mfa">) {
  const gate = await requireSuperAdmin();
  if (gate instanceof Response) return gate;

  const { id } = await ctx.params;
  const target = await getProfile(id);
  if (!target) return Response.json({ error: "Not found" }, { status: 404 });

  const denyReason = whyCannotAct(gate, target);
  if (denyReason) {
    // An attempt on a peer administrator is worth a row of its own; "you
    // can't change your own account" is just a UI slip.
    if (denyReason === PEER_ADMIN_DENIED) {
      recordAccess(gate, "permission_denied", {
        targetUserId: id,
        targetEmail: target.email,
        facilityId: target.facilityId,
        details: { reason: "peer_admin_action" },
      });
    }
    return Response.json({ error: denyReason }, { status: 403 });
  }

  try {
    await adminResetMfa(id);
  } catch (err) {
    console.error(`[reset-mfa] ${err instanceof Error ? err.message : String(err)}`);
    return Response.json({ error: "Could not reset two-factor authentication" }, { status: 502 });
  }

  await setMfaEnrolled(id, false);
  // Drops this process's cached copy of the target's session (which still
  // says mfaEnrolled=true). ponytail: the target's live Supabase sessions are
  // NOT revoked — supabase-js's admin.signOut() takes a JWT, not a user id.
  // If a lost-device reset must also log the device out, deactivate and
  // reactivate the account (both ban the auth user), or add a GoTrue admin
  // logout call when the SDK exposes one.
  invalidateSession(id);
  recordAccess(gate, "reset_mfa", { targetUserId: id, targetEmail: target.email, facilityId: target.facilityId });

  return Response.json({ ok: true });
}

export const POST = withAudit("/api/admin/users/[id]/reset-mfa", POST_handler);
