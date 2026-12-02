import { withAudit } from "@/lib/withAudit";
import { requireSuperAdmin } from "@/lib/auth";
import { loadUsageReport, usageFilters } from "@/lib/usage";

/** Reducto credits by day, facility, user and requisition. TrueMed admins only. */
async function GET_handler(request: Request) {
  const gate = await requireSuperAdmin();
  if (gate instanceof Response) return gate;
  const filters = usageFilters(new URL(request.url).searchParams);
  if (filters instanceof Response) return filters;
  return Response.json(await loadUsageReport(filters));
}

export const GET = withAudit("/api/admin/usage", GET_handler);
