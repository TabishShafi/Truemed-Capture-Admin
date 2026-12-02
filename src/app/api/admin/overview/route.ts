import { withAudit } from "@/lib/withAudit";
import { requireSuperAdmin } from "@/lib/auth";
import { getOverview, OVERVIEW_WINDOW_DAYS, type OverviewWindowDays } from "@/lib/adminStats";

/**
 * Aggregate counts for the admin panel's overview screen.
 *
 * `facilityId` in the query string is honoured ONLY for a super_admin, and
 * only to narrow their view to one facility — omitting it gives them the
 * system-wide picture, which is the sensible default for a READ. That is
 * deliberately different from scopeFacility() in lib/roles.ts, which refuses
 * to default a super_admin's WRITE to "all facilities": an accidental
 * system-wide report is harmless, an accidental system-wide mutation is not.
 * A facility_admin's own facilityId is used regardless of what the query
 * string says — there is nothing for them to switch between.
 */
async function GET_handler(request: Request) {
  const gate = await requireSuperAdmin();
  if (gate instanceof Response) return gate;

  const params = new URL(request.url).searchParams;
  const requested = params.get("facilityId");
  const facilityId = gate.role === "super_admin" ? requested : gate.facilityId;

  // Never trust a client-supplied number into a query window unchecked —
  // anything outside the three the UI actually offers falls back to 7.
  const requestedDays = Number(params.get("days"));
  const days: OverviewWindowDays = (OVERVIEW_WINDOW_DAYS as readonly number[]).includes(requestedDays)
    ? (requestedDays as OverviewWindowDays)
    : 7;

  const overview = await getOverview(facilityId, days);
  return Response.json(overview);
}

export const GET = withAudit("/api/admin/overview", GET_handler);
