import { withAudit } from "@/lib/withAudit";
import { invalidateSession, requireSuperAdmin } from "@/lib/auth";
import { normalizeScanPages, SCAN_PAGE_MAX } from "@/lib/scanPages";
import { getFacility, updateFacility, REQUISITION_TYPE_LABELS, type FacilityPatch } from "@/lib/facilities";
import { listProfiles } from "@/lib/profiles";
import { recordAccess } from "@/lib/accessLog";
import { invalidateIndex } from "@/lib/compendium";
import type { FacilityConfig } from "@/lib/types";

const ENVIRONMENTS = new Set(["dev", "qa", "uat", "prod"]);
const REQUISITION_TYPES = new Set(Object.keys(REQUISITION_TYPE_LABELS).map(Number));

async function GET_handler(_request: Request, ctx: RouteContext<"/api/admin/facilities/[id]">) {
  const gate = await requireSuperAdmin();
  if (gate instanceof Response) return gate;

  const { id } = await ctx.params;
  const facility = await getFacility(id);
  if (!facility) return Response.json({ error: "Not found" }, { status: 404 });
  return Response.json({ facility });
}

interface PatchBody {
  name?: string;
  active?: boolean;
  labConfig?: Partial<FacilityConfig>;
}

async function PATCH_handler(request: Request, ctx: RouteContext<"/api/admin/facilities/[id]">) {
  const gate = await requireSuperAdmin();
  if (gate instanceof Response) return gate;

  const { id } = await ctx.params;
  const existing = await getFacility(id);
  if (!existing) return Response.json({ error: "Not found" }, { status: 404 });

  const body = (await request.json().catch(() => ({}))) as PatchBody;
  const patch: FacilityPatch = {};

  // Trust boundary: these route a facility's patient orders to a lab, and the
  // table has no CHECKs on the numeric ids. A string where an integer belongs
  // used to reach the createorder URL as "undefined".
  if (body.name !== undefined) {
    if (typeof body.name !== "string" || body.name.length > 200) return Response.json({ error: "Name must be text up to 200 characters" }, { status: 400 });
    const name = body.name.trim();
    if (!name) return Response.json({ error: "Name cannot be empty" }, { status: 400 });
    patch.name = name;
  }
  if (body.active !== undefined) {
    if (typeof body.active !== "boolean") return Response.json({ error: "active must be true or false" }, { status: 400 });
    patch.active = body.active;
  }

  if (body.labConfig) {
    const cfg = body.labConfig;
    if (typeof cfg !== "object") return Response.json({ error: "labConfig must be an object" }, { status: 400 });
    for (const key of ["labId", "primaryLabId", "masterIntegrationId"] as const) {
      const v = (cfg as Record<string, unknown>)[key];
      if (v !== undefined && v !== null && !(Number.isInteger(v) && (v as number) > 0)) {
        return Response.json({ error: `${key} must be a positive whole number` }, { status: 400 });
      }
    }
    for (const key of ["facilityId", "facilityExternalCode", "facilityIdType", "requisitionStatusCode"] as const) {
      const v = (cfg as Record<string, unknown>)[key];
      if (v !== undefined && v !== null && !(typeof v === "string" && v.length <= 100)) {
        return Response.json({ error: `${key} must be text up to 100 characters` }, { status: 400 });
      }
    }
    for (const key of ["ceEmrId", "addressStreet", "addressCity", "addressState", "addressZip", "ceSourceTube"] as const) {
      const v = (cfg as Record<string, unknown>)[key];
      if (v !== undefined && v !== null && !(typeof v === "string" && v.length <= 200)) {
        return Response.json({ error: `${key} must be text up to 200 characters` }, { status: 400 });
      }
    }
    for (const key of ["sendCe", "sendCreateOrder"] as const) {
      const v = (cfg as Record<string, unknown>)[key];
      if (v !== undefined && typeof v !== "boolean") return Response.json({ error: `${key} must be true or false` }, { status: 400 });
    }
    // Project One takes a facility's orders through one API, never both (0056_order_api.sql).
    if (cfg.sendCe === true && cfg.sendCreateOrder === true) {
      return Response.json({ error: "A facility sends to CE or createorder, not both" }, { status: 400 });
    }
    if (cfg.ceSpecimenType !== undefined && !["facility", "pickup", "lab"].includes(cfg.ceSpecimenType)) {
      return Response.json({ error: "ceSpecimenType must be facility, pickup or lab" }, { status: 400 });
    }
    if (cfg.ceVenipuncture !== undefined && cfg.ceVenipuncture !== null && cfg.ceVenipuncture !== "Yes" && cfg.ceVenipuncture !== "No") {
      return Response.json({ error: "ceVenipuncture must be Yes, No or empty" }, { status: 400 });
    }
    // Read-only: the name is set with `name`, not through the lab settings.
    delete cfg.facilityName;
    if (cfg.environment !== undefined && cfg.environment !== null && !ENVIRONMENTS.has(cfg.environment)) {
      return Response.json({ error: "Environment must be dev, qa, uat or prod" }, { status: 400 });
    }
    if (cfg.requisitionType !== undefined && !REQUISITION_TYPES.has(cfg.requisitionType)) {
      return Response.json({ error: "Unknown requisition type" }, { status: 400 });
    }
    if (cfg.scanPages !== undefined) {
      const pages = normalizeScanPages(cfg.scanPages);
      if (pages === undefined) return Response.json({ error: `scanPages must be a list of page numbers 1-${SCAN_PAGE_MAX}` }, { status: 400 });
      cfg.scanPages = pages;
    }
    for (const key of ["extractionNotes", "splitNotes"] as const) {
      const v = cfg[key];
      if (v !== undefined && v !== null && (typeof v !== "string" || v.length > 2000)) {
        return Response.json({ error: `${key === "splitNotes" ? "Split" : "Extraction"} notes must be text, at most 2000 characters` }, { status: 400 });
      }
    }
    if (cfg.requisitionTypes !== undefined) {
      if (!Array.isArray(cfg.requisitionTypes) || cfg.requisitionTypes.length === 0) {
        return Response.json({ error: "A facility must handle at least one requisition type" }, { status: 400 });
      }
      const unknown = cfg.requisitionTypes.filter((t) => !REQUISITION_TYPES.has(t));
      if (unknown.length > 0) {
        return Response.json({ error: `Unknown requisition type: ${unknown.join(", ")}` }, { status: 400 });
      }
    }

    // The primary has to be one of the declared types. Migration 0026 enforces
    // this with a CHECK as well — the database is the thing that cannot be
    // bypassed — but a constraint violation surfaces as a raw Postgres error,
    // and this is a rule an administrator can plausibly trip by unticking the
    // type that happens to be primary. Checked against the values AFTER the
    // patch, since either side of the pair may be the one being changed.
    const nextTypes = cfg.requisitionTypes ?? existing.labConfig.requisitionTypes;
    const nextPrimary = cfg.requisitionType ?? existing.labConfig.requisitionType;
    if (!nextTypes.includes(nextPrimary)) {
      return Response.json(
        {
          error: `The primary type (${REQUISITION_TYPE_LABELS[nextPrimary] ?? nextPrimary}) must be one of the types this facility handles.`,
        },
        { status: 400 }
      );
    }
    // Only the shape FacilityConfig declares ever reaches updateFacility() —
    // it reads these keys by name and nothing else — so a body that tried to
    // smuggle credentials or any other column has nothing to smuggle them
    // into. No credential field exists on this type to accept in the first
    // place.
    patch.labConfig = cfg;
  }

  const facility = await updateFacility(id, patch);
  // A switched order API switches the compendium the facility matches against (0057).
  invalidateIndex();
  // Deactivating: the 60s session cache would otherwise keep answering "active"
  // for everyone at the facility. The database side is migration 0030.
  if (patch.active === false) {
    for (const p of await listProfiles(id)) invalidateSession(p.id);
  }
  // What changed, not just that something did — a lab-routing edit re-points
  // where a facility's patient orders go, and the audit row is the only record.
  recordAccess(gate, "update_facility", {
    facilityId: id,
    details: { changed: Object.keys(body.labConfig ?? {}).concat(patch.name !== undefined ? ["name"] : [], patch.active !== undefined ? [`active=${patch.active}`] : []) },
  });
  return Response.json({ facility });
}

export const GET = withAudit("/api/admin/facilities/[id]", GET_handler);
export const PATCH = withAudit("/api/admin/facilities/[id]", PATCH_handler);
