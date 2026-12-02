import { withAudit } from "@/lib/withAudit";
import { requireSuperAdmin } from "@/lib/auth";
import { listUsage, requisitionNumbers, usageFilters } from "@/lib/usage";

function csvField(value: string | number | boolean | null | undefined): string {
  let s = value === null || value === undefined ? "" : String(value);
  // A leading = + - @ turns a cell into a formula in a spreadsheet.
  if (/^[=+\-@\t\r]/.test(s)) s = `'${s}`;
  return /[",\n]/.test(s) ? `"${s.replace(/"/g, '""')}"` : s;
}

/**
 * Every ledger row of the period as a CSV — one line per billed Reducto call,
 * with its job id, for reconciling against Reducto's invoice. TrueMed admins only.
 */
async function GET_handler(request: Request) {
  const gate = await requireSuperAdmin();
  if (gate instanceof Response) return gate;
  const filters = usageFilters(new URL(request.url).searchParams);
  if (filters instanceof Response) return filters;

  const rows = await listUsage(filters);
  const numbers = await requisitionNumbers([...new Set(rows.map((r) => r.requisitionId).filter((id): id is string => Boolean(id)))]);
  const header = ["Time", "Kind", "Deep scan", "Credits", "Pages", "Requisition", "Requisition ID", "Upload ID", "User", "Facility ID", "Reducto job ID"];
  const lines = rows.map((r) =>
    [r.at, r.kind, r.deep, r.credits, r.pages, r.requisitionId ? numbers.get(r.requisitionId) ?? "(deleted)" : "", r.requisitionId, r.uploadId, r.userEmail, r.facilityId, r.jobId]
      .map(csvField)
      .join(",")
  );
  const body = [header.join(","), ...lines].join("\r\n") + "\r\n";
  return new Response(body, {
    headers: {
      "Content-Type": "text/csv; charset=utf-8",
      "Content-Disposition": `attachment; filename="reducto-usage-${filters.from}-to-${filters.to}.csv"`,
    },
  });
}

export const GET = withAudit("/api/admin/usage/export", GET_handler);
