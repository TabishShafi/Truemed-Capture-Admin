import { withAudit } from "@/lib/withAudit";
import { requireSuperAdmin } from "@/lib/auth";
import { listProfiles } from "@/lib/profiles";
import { ASSIGNABLE_BY } from "@/lib/roles";

/**
 * Everyone at the caller's facility, or — for a super_admin with no
 * `facilityId` in the query string — everyone everywhere. See the identical
 * reasoning in /api/admin/overview: this is a READ, so defaulting a
 * super_admin to "all" is the useful behaviour, not the dangerous one.
 *
 * Status (active / pending invite / deactivated) is not filtered server-side.
 * A facility's user count is realistically small; the toolbar filters the
 * full list client-side, the same pattern the queue's own Worklist uses.
 */
async function GET_handler(request: Request) {
  const gate = await requireSuperAdmin();
  if (gate instanceof Response) return gate;

  const requested = new URL(request.url).searchParams.get("facilityId");
  const facilityId = gate.role === "super_admin" ? requested : gate.facilityId;

  const users = await listProfiles(facilityId);

  // The exact list of roles this caller may assign, so the UI's role picker
  // and this route's own enforcement in PATCH /api/admin/users/[id] are
  // reading the SAME rule rather than two copies that could drift.
  return Response.json({ users, canAssign: ASSIGNABLE_BY[gate.role] });
}

export const GET = withAudit("/api/admin/users", GET_handler);
