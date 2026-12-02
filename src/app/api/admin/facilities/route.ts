import { withAudit } from "@/lib/withAudit";
import { requireSuperAdmin } from "@/lib/auth";
import { listFacilities, createFacility } from "@/lib/facilities";
import { getFacilityBreakdown } from "@/lib/adminStats";
import { recordAccess } from "@/lib/accessLog";

/** TrueMed staff only. */
async function GET_handler() {
  const gate = await requireSuperAdmin();
  if (gate instanceof Response) return gate;

  const [facilities, breakdown] = await Promise.all([listFacilities(), getFacilityBreakdown()]);
  const byId = new Map(breakdown.map((b) => [b.facilityId, b]));
  const enriched = facilities.map((f) => {
    const b = byId.get(f.id);
    return b ? { ...f, stats: { todayIntake: b.todayIntake, exceptionRate: b.exceptionRate } } : f;
  });

  return Response.json({ facilities: enriched });
}

const CODE_RE = /^[A-Za-z][A-Za-z0-9]{1,7}$/;

async function POST_handler(request: Request) {
  const gate = await requireSuperAdmin();
  if (gate instanceof Response) return gate;

  const body = (await request.json().catch(() => ({}))) as { name?: string; code?: string };
  const name = (body.name ?? "").trim();
  const code = (body.code ?? "").trim();

  if (!name) return Response.json({ error: "A name is required" }, { status: 400 });
  if (!CODE_RE.test(code)) {
    return Response.json(
      { error: "The code must be 2-8 letters or digits, starting with a letter (e.g. HRC)." },
      { status: 400 }
    );
  }

  let facility;
  try {
    facility = await createFacility({ name, code });
  } catch (err) {
    const message = err instanceof Error ? err.message : String(err);
    const duplicate = /duplicate key|already exists/i.test(message);
    return Response.json(
      { error: duplicate ? `The code "${code.toUpperCase()}" is already in use.` : "Could not create the facility." },
      { status: duplicate ? 409 : 500 }
    );
  }

  recordAccess(gate, "create_facility", { facilityId: facility.id });
  return Response.json({ facility }, { status: 201 });
}

export const GET = withAudit("/api/admin/facilities", GET_handler);
export const POST = withAudit("/api/admin/facilities", POST_handler);
