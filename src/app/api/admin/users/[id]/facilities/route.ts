import { withAudit } from "@/lib/withAudit";
import { requireSuperAdmin } from "@/lib/auth";
import { getProfile } from "@/lib/profiles";
import { listFacilities } from "@/lib/facilities";
import { setUserFacilities, userFacilityIds } from "@/lib/userFacilities";
import { recordAccess } from "@/lib/accessLog";

/** The facilities a user may work in (migration 0054). TrueMed admins only. */
async function GET_handler(_request: Request, ctx: RouteContext<"/api/admin/users/[id]/facilities">) {
  const gate = await requireSuperAdmin();
  if (gate instanceof Response) return gate;
  const { id } = await ctx.params;
  const target = await getProfile(id);
  if (!target) return Response.json({ error: "Not found" }, { status: 404 });
  return Response.json({ facilityIds: target.role === "super_admin" ? [] : await userFacilityIds(id, target.facilityId) });
}

async function PUT_handler(request: Request, ctx: RouteContext<"/api/admin/users/[id]/facilities">) {
  const gate = await requireSuperAdmin();
  if (gate instanceof Response) return gate;
  const { id } = await ctx.params;
  const target = await getProfile(id);
  if (!target) return Response.json({ error: "Not found" }, { status: 404 });
  if (target.role === "super_admin") {
    return Response.json({ error: "TrueMed admins see every facility; there is nothing to assign" }, { status: 400 });
  }

  const body = (await request.json().catch(() => ({}))) as { facilityIds?: unknown };
  const ids = Array.isArray(body.facilityIds) ? [...new Set(body.facilityIds.filter((x): x is string => typeof x === "string"))] : [];
  if (ids.length === 0) return Response.json({ error: "Choose at least one facility" }, { status: 400 });
  const known = new Map((await listFacilities()).map((f) => [f.id, f]));
  const bad = ids.filter((f) => !known.get(f)?.active);
  if (bad.length > 0) return Response.json({ error: "Unknown or inactive facility" }, { status: 400 });

  const before = await userFacilityIds(id, target.facilityId);
  await setUserFacilities(id, target.facilityId, ids);
  const name = (f: string) => known.get(f)?.name ?? f;
  recordAccess(gate, "set_user_facilities", {
    targetUserId: id,
    targetEmail: target.email,
    facilityId: target.facilityId,
    details: { changed: [`facilities: ${before.map(name).join(", ") || "none"} → ${ids.map(name).join(", ")}`] },
  });
  return Response.json({ facilityIds: ids });
}

export const GET = withAudit("/api/admin/users/[id]/facilities", GET_handler);
export const PUT = withAudit("/api/admin/users/[id]/facilities", PUT_handler);
