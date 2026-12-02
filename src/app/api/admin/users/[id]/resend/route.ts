import { withAudit } from "@/lib/withAudit";
import { requireSuperAdmin } from "@/lib/auth";
import { getProfile, resendInvite } from "@/lib/profiles";
import { PEER_ADMIN_DENIED, whyCannotAct } from "@/lib/roles";
import { captureUrl } from "@/lib/appUrl";
import { recordAccess } from "@/lib/accessLog";

async function POST_handler(request: Request, ctx: RouteContext<"/api/admin/users/[id]/resend">) {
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
    return Response.json({ error: "This account has already signed in. Use Reset password instead." }, { status: 409 });
  }

  const result = await resendInvite(target.email, `${captureUrl()}/auth/confirm?type=recovery&next=/accept-invite`);
  if (!result.ok) return Response.json({ error: result.error }, { status: 502 });

  recordAccess(gate, "resend_invite", { targetUserId: id, targetEmail: target.email, facilityId: target.facilityId });
  return Response.json({ ok: true });
}

export const POST = withAudit("/api/admin/users/[id]/resend", POST_handler);
