import { withAudit } from "@/lib/withAudit";
import { requireSuperAdmin } from "@/lib/auth";
import { getFacility } from "@/lib/facilities";
import { getFacilityLabIds, listLabs, setFacilityLabIds } from "@/lib/compendium";
import { recordAccess } from "@/lib/accessLog";

// Which performing labs a facility orders from, in preference order. A
// facility_admin reaches only their own facility; a super_admin any.

async function gateFor(id: string) {
  const gate = await requireSuperAdmin();
  if (gate instanceof Response) return gate;
  if (gate.role !== "super_admin" && gate.facilityId !== id) return Response.json({ error: "Not found" }, { status: 404 });
  if (!(await getFacility(id))) return Response.json({ error: "Not found" }, { status: 404 });
  return gate;
}

async function GET_handler(_request: Request, ctx: RouteContext<"/api/admin/facilities/[id]/labs">) {
  const { id } = await ctx.params;
  const gate = await gateFor(id);
  if (gate instanceof Response) return gate;
  return Response.json({ labIds: await getFacilityLabIds(id) });
}

async function PUT_handler(request: Request, ctx: RouteContext<"/api/admin/facilities/[id]/labs">) {
  const { id } = await ctx.params;
  const gate = await gateFor(id);
  if (gate instanceof Response) return gate;

  const body = (await request.json().catch(() => null)) as { labIds?: unknown } | null;
  const labIds = body?.labIds;
  if (!Array.isArray(labIds) || labIds.length > 50 || !labIds.every((v) => typeof v === "string")) {
    return Response.json({ error: "labIds must be a list of lab ids" }, { status: 400 });
  }
  const known = new Set((await listLabs()).map((l) => l.id));
  if (!labIds.every((v) => known.has(v))) return Response.json({ error: "Unknown lab" }, { status: 400 });

  await setFacilityLabIds(id, [...new Set(labIds)]);
  recordAccess(gate, "set_facility_labs", { facilityId: id, details: { labIds } });
  return Response.json({ labIds });
}

export const GET = withAudit("/api/admin/facilities/[id]/labs", GET_handler);
export const PUT = withAudit("/api/admin/facilities/[id]/labs", PUT_handler);
