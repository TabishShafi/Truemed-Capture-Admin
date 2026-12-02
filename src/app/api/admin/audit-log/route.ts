import { withAudit } from "@/lib/withAudit";
import { requireSuperAdmin } from "@/lib/auth";
import { badDateParams, listAuditLog, type AuditLogFilters } from "@/lib/auditLog";
import type { AccessAction } from "@/lib/accessLog";

/**
 * Who touched what, and when. Visible to facility_admin (their own facility
 * only) and super_admin (every facility, or one via ?facilityId=) — see the
 * identical reasoning in /api/admin/overview: this is a READ, so defaulting
 * a super_admin to "all" is the useful behaviour, not the dangerous one.
 */
async function GET_handler(request: Request) {
  const gate = await requireSuperAdmin();
  if (gate instanceof Response) return gate;

  const params = new URL(request.url).searchParams;
  const requested = params.get("facilityId");
  const facilityId = gate.role === "super_admin" ? requested : gate.facilityId;

  // Not validated against the AccessAction union: this only narrows a SELECT
  // the caller is already allowed to read, so an unrecognised value is just
  // an empty page, never a security question.
  const action = (params.get("action") || null) as AccessAction | null;

  const bad = badDateParams(params);
  if (bad) return bad;

  const page = await listAuditLog({
    facilityId,
    action,
    userId: params.get("userId"),
    sessionId: params.get("sessionId"),
    requisitionNumber: params.get("requisitionNumber"),
    from: params.get("from"),
    to: params.get("to"),
    outcome: (params.get("outcome") || null) as AuditLogFilters["outcome"],
    source: (params.get("source") || null) as AuditLogFilters["source"],
    cursor: params.get("cursor"),
  });
  return Response.json(page);
}

export const GET = withAudit("/api/admin/audit-log", GET_handler);
