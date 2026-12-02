import { withAudit } from "@/lib/withAudit";
import { requireSuperAdmin } from "@/lib/auth";
import { createInvite, findProfileByEmail } from "@/lib/profiles";
import { getFacility } from "@/lib/facilities";
import { canAssignRole, isAppRole } from "@/lib/roles";
import { captureUrl } from "@/lib/appUrl";
import { recordAccess } from "@/lib/accessLog";

const EMAIL_RE = /^[^\s@]+@[^\s@]+\.[^\s@]+$/;

async function POST_handler(request: Request) {
  const gate = await requireSuperAdmin();
  if (gate instanceof Response) return gate;

  const body = (await request.json().catch(() => ({}))) as {
    email?: string;
    role?: string;
    facilityId?: string;
  };

  const email = (body.email ?? "").trim().toLowerCase();
  if (!EMAIL_RE.test(email)) {
    return Response.json({ error: "A valid email address is required" }, { status: 400 });
  }

  if (!isAppRole(body.role)) {
    return Response.json({ error: "Unknown role" }, { status: 400 });
  }
  const role = body.role;

  // The FIRST barrier against escalation: a facility_admin cannot even name
  // super_admin as the role to assign. See lib/roles.ts's ASSIGNABLE_BY.
  if (!canAssignRole(gate.role, role)) {
    return Response.json({ error: "You cannot assign that role" }, { status: 403 });
  }

  // The facility comes from the SESSION for a facility_admin, never the
  // request body — otherwise one facility's administrator could plant an
  // account in a facility they do not run. super_admin has no facility of
  // their own and must name one, unless the invite IS for another super_admin.
  let facilityId: string | null;
  if (role === "super_admin") {
    facilityId = null;
  } else if (gate.role === "super_admin") {
    if (!body.facilityId) {
      return Response.json({ error: "A facility is required for this role" }, { status: 400 });
    }
    // Checked before the email goes out: an invite into a facility that does
    // not exist or is switched off is an account that can never sign in.
    const facility = await getFacility(body.facilityId);
    if (!facility) return Response.json({ error: "Unknown facility" }, { status: 400 });
    if (!facility.active) return Response.json({ error: "That facility is inactive" }, { status: 400 });
    facilityId = body.facilityId;
  } else {
    facilityId = gate.facilityId;
  }

  // A super_admin sees every account, so nothing is protected by vagueness
  // for them — say what is actually wrong and where the account lives.
  // (For a facility_admin the cross-facility case stays indistinguishable
  // from a send failure — see createInvite.)
  if (gate.role === "super_admin") {
    const existing = await findProfileByEmail(email);
    if (existing) {
      return Response.json(
        {
          error: existing.facilityName
            ? `That address already has an account at ${existing.facilityName}. Change its role or facility from the Users list instead.`
            : "That address already has a TrueMed account. Change its role from the Users list instead.",
        },
        { status: 409 }
      );
    }
  }

  const result = await createInvite({
    email,
    role,
    facilityId,
    invitedBy: gate.id,
    redirectTo: `${captureUrl()}/auth/confirm?type=invite&next=/accept-invite`,
  });

  if (!result.ok) {
    return Response.json({ error: result.error }, { status: result.status });
  }

  recordAccess(gate, "invite_user", { targetUserId: result.profile.id, targetEmail: email, facilityId });

  return Response.json({ user: result.profile }, { status: 201 });
}

export const POST = withAudit("/api/admin/users/invite", POST_handler);
