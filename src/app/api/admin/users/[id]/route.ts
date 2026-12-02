import { withAudit } from "@/lib/withAudit";
import { requireSuperAdmin } from "@/lib/auth";
import { getProfile, listProfiles, setRole, deactivate, reactivate } from "@/lib/profiles";
import { getFacility } from "@/lib/facilities";
import { canAssignRole, isAppRole, isLastActiveSuperAdmin, PEER_ADMIN_DENIED, whyCannotAct } from "@/lib/roles";
import { recordAccess } from "@/lib/accessLog";

/**
 * Changes a role OR an active flag — never both in one call. An atomic
 * demote-and-deactivate is not a real workflow anyone asked for, and allowing
 * it would double the confirmation copy the admin UI has to write for a
 * combination nobody uses.
 */
async function PATCH_handler(request: Request, ctx: RouteContext<"/api/admin/users/[id]">) {
  const gate = await requireSuperAdmin();
  if (gate instanceof Response) return gate;

  const { id } = await ctx.params;
  const body = (await request.json().catch(() => ({}))) as { role?: string; active?: boolean; facilityId?: string };

  if (body.role !== undefined && body.active !== undefined) {
    return Response.json({ error: "Change either the role or the active status, not both, in one request" }, { status: 400 });
  }
  if (body.role === undefined && body.active === undefined) {
    return Response.json({ error: "Nothing to change" }, { status: 400 });
  }

  const target = await getProfile(id);
  if (!target) {
    // Same 404 whether the account doesn't exist or belongs to another
    // facility — a 403 here would confirm which.
    return Response.json({ error: "Not found" }, { status: 404 });
  }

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

  if (body.role !== undefined) {
    if (!isAppRole(body.role)) return Response.json({ error: "Unknown role" }, { status: 400 });
    if (!canAssignRole(gate.role, body.role)) {
      return Response.json({ error: "You cannot assign that role" }, { status: 403 });
    }
    if (target.role === "super_admin" && body.role !== "super_admin") {
      const supers = (await listProfiles(null)).filter((p) => p.role === "super_admin");
      if (isLastActiveSuperAdmin(target.id, supers)) {
        return Response.json(
          { error: "This is the only TrueMed administrator left. Appoint another before removing this one's access." },
          { status: 409 }
        );
      }
    }

    // Crossing the super_admin boundary changes the facility too: up to
    // super_admin drops it, down from super_admin needs one named.
    let facilityId: string | null | undefined;
    if (body.role === "super_admin") {
      facilityId = null;
    } else if (target.facilityId === null) {
      if (!body.facilityId) {
        return Response.json({ error: "facilityId is required when moving a TrueMed account into a facility" }, { status: 400 });
      }
      const facility = await getFacility(body.facilityId);
      if (!facility) return Response.json({ error: "Unknown facility" }, { status: 400 });
      facilityId = body.facilityId;
    }

    const updated = await setRole(id, body.role, facilityId);
    recordAccess(gate, "change_role", {
      targetUserId: id,
      targetEmail: target.email,
      facilityId: updated.facilityId ?? target.facilityId,
      details: { changed: [`role: ${target.role} → ${body.role}`] },
    });
    return Response.json({ user: updated });
  }

  if (body.active === false) {
    if (target.role === "super_admin") {
      const supers = (await listProfiles(null)).filter((p) => p.role === "super_admin");
      if (isLastActiveSuperAdmin(target.id, supers)) {
        return Response.json(
          { error: "This is the only TrueMed administrator left. Appoint another before deactivating this one." },
          { status: 409 }
        );
      }
    }
    const updated = await deactivate(id);
    recordAccess(gate, "deactivate_user", { targetUserId: id, targetEmail: target.email, facilityId: target.facilityId });
    return Response.json({ user: updated });
  }

  const updated = await reactivate(id);
  recordAccess(gate, "reactivate_user", { targetUserId: id, targetEmail: target.email, facilityId: target.facilityId });
  return Response.json({ user: updated });
}

export const PATCH = withAudit("/api/admin/users/[id]", PATCH_handler);
