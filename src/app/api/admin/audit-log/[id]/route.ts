import { withAudit } from "@/lib/withAudit";
import { requireSuperAdmin } from "@/lib/auth";
import { getAuditEntry } from "@/lib/auditLog";

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

/**
 * One audit entry and the actions around it in the same session — the audit
 * log's detail page. Same gate and facility scoping as GET /api/admin/audit-log.
 */
async function GET_handler(request: Request, ctx: RouteContext<"/api/admin/audit-log/[id]">) {
  const gate = await requireSuperAdmin();
  if (gate instanceof Response) return gate;
  const { id } = await ctx.params;
  if (!UUID.test(id)) return Response.json({ error: "Not found" }, { status: 404 });

  const requested = new URL(request.url).searchParams.get("facilityId");
  const facilityId = gate.role === "super_admin" ? requested : gate.facilityId;
  const found = await getAuditEntry(id, facilityId);
  if (!found) return Response.json({ error: "Not found" }, { status: 404 });
  return Response.json(found);
}

export const GET = withAudit("/api/admin/audit-log/[id]", GET_handler);
