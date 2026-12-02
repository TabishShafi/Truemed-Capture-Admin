import { withAudit } from "@/lib/withAudit";
import { requireSuperAdmin } from "@/lib/auth";
import { badDateParams, listSessions } from "@/lib/auditLog";

/**
 * One row per real sign-in-to-sign-out session — see 0021's access_log_sessions
 * view and lib/auth.ts's getClaims() swap for where session_id comes from.
 * Same visibility and facility-scoping shape as /api/admin/audit-log.
 */
async function GET_handler(request: Request) {
  const gate = await requireSuperAdmin();
  if (gate instanceof Response) return gate;

  const params = new URL(request.url).searchParams;
  const requested = params.get("facilityId");
  const facilityId = gate.role === "super_admin" ? requested : gate.facilityId;

  const bad = badDateParams(params);
  if (bad) return bad;

  const page = await listSessions({
    facilityId,
    userId: params.get("userId"),
    from: params.get("from"),
    to: params.get("to"),
    cursor: params.get("cursor"),
  });
  return Response.json(page);
}

export const GET = withAudit("/api/admin/audit-log/sessions", GET_handler);
