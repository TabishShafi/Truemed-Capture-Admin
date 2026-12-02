import { withAudit } from "@/lib/withAudit";
import { requireSuperAdmin } from "@/lib/auth";
import { getProfile, revokeInvite } from "@/lib/profiles";
import { PEER_ADMIN_DENIED, whyCannotAct } from "@/lib/roles";
import { recordAccess } from "@/lib/accessLog";

/**
 * Cancels an invite that was never accepted. Deletes the account outright —
 * see revokeInvite's own note on why that is correct only while
 * accepted_at is still null. An accepted account is deactivated instead,
 * through PATCH /api/admin/users/[id], never deleted here.
 */
async function POST_handler(request: Request, ctx: RouteContext<"/api/admin/users/[id]/revoke">) {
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

  if (target.acceptedAt !== null) {
    return Response.json(
      { error: "This account has already signed in and cannot be revoked — deactivate it instead." },
      { status: 409 }
    );
  }

  await revokeInvite(id);
  recordAccess(gate, "revoke_invite", { targetUserId: id, targetEmail: target.email, facilityId: target.facilityId });
  return Response.json({ ok: true });
}

export const POST = withAudit("/api/admin/users/[id]/revoke", POST_handler);
