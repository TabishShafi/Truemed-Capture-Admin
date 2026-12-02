import { withAudit } from "@/lib/withAudit";
import { requireSuperAdmin } from "@/lib/auth";
import { badDateParams, listAuditLogAll, type AuditLogEntry, type AuditLogFilters } from "@/lib/auditLog";
import { listFacilities } from "@/lib/facilities";
import { recordAccess } from "@/lib/accessLog";
import type { AccessAction } from "@/lib/accessLog";

/**
 * The audit log itself, as a downloadable CSV — for handing a filtered range
 * to a compliance request or opening in a spreadsheet, neither of which the
 * live screen is built for. Same filters and same facility_admin/super_admin
 * scoping as GET /api/admin/audit-log; this is a different SHAPE of the same
 * read, not a different capability.
 *
 * Unpaginated (up to a cap) rather than looping the screen's 50-row cursor —
 * see listAuditLogAll's own note. Capped, not open-ended: an export with no
 * bound could return years of history in one response.
 */
function csvField(value: string | number | null | undefined): string {
  let s = value === null || value === undefined ? "" : String(value);
  // A leading =, +, -, @ or tab makes a spreadsheet evaluate the cell as a
  // formula. Two of these columns — the failed-login email and the user
  // agent — are attacker-controlled, and the person opening the export is an
  // administrator. Prefixed with an apostrophe, the standard neutraliser.
  if (/^[=+\-@\t\r]/.test(s)) s = `'${s}`;
  // Quoted whenever it could otherwise be misread — a comma, a quote, or a
  // newline (this app now records a user-agent string, which is exactly the
  // kind of free text that can contain any of these).
  if (/[",\n]/.test(s)) return `"${s.replace(/"/g, '""')}"`;
  return s;
}

function csvRow(values: (string | number | null | undefined)[]): string {
  return values.map(csvField).join(",") + "\r\n";
}

const COLUMNS = [
  "Time",
  "Actor Email",
  "Actor Role",
  "Action",
  "Result",
  "HTTP Status",
  "Error",
  "Duration (ms)",
  "Request",
  "Source",
  "Target",
  "Facility",
  "Session ID",
  "IP Address",
  "User Agent",
  "Fields Total",
  "Fields Auto-verified",
  "Fields Needing Review",
  "Fields Resolved",
  "Status",
  "Confidence",
  "Pages",
];

function toRow(entry: AuditLogEntry, facilityName: string): string {
  const target = entry.requisitionNumber ?? entry.targetEmail ?? "";
  const f = entry.details?.fields;
  return csvRow([
    entry.at,
    entry.userEmail,
    entry.actorRole,
    entry.event ?? entry.action,
    entry.outcome,
    entry.httpStatus,
    entry.error,
    entry.durationMs,
    entry.method && entry.route ? `${entry.method} ${entry.route}` : "",
    entry.source,
    target,
    facilityName,
    entry.sessionId,
    entry.ipAddress,
    entry.userAgent,
    f?.total,
    f?.matched,
    f?.conflicts,
    f?.resolved,
    entry.details?.status,
    entry.details?.documentConfidence,
    entry.details?.pages,
  ]);
}

async function GET_handler(request: Request) {
  const gate = await requireSuperAdmin();
  if (gate instanceof Response) return gate;

  const params = new URL(request.url).searchParams;
  const requested = params.get("facilityId");
  const facilityId = gate.role === "super_admin" ? requested : gate.facilityId;
  const action = (params.get("action") || null) as AccessAction | null;
  const bad = badDateParams(params);
  if (bad) return bad;

  const { entries, truncated } = await listAuditLogAll({
    facilityId,
    action,
    userId: params.get("userId"),
    sessionId: params.get("sessionId"),
    requisitionNumber: params.get("requisitionNumber"),
    from: params.get("from"),
    to: params.get("to"),
    outcome: (params.get("outcome") || null) as AuditLogFilters["outcome"],
    source: (params.get("source") || null) as AuditLogFilters["source"],
  });

  // One lookup, not one per row — cheap regardless of scope: a facility_admin's
  // rows only ever name their own facility, so this reveals nothing beyond
  // what the export already contains.
  const facilities = await listFacilities();
  const facilityName = (id: string | null) =>
    id ? (facilities.find((f) => f.id === id)?.name ?? "—") : (gate.role === "super_admin" ? "System-wide" : "—");

  const body = COLUMNS.join(",") + "\r\n" + entries.map((e) => toRow(e, facilityName(e.facilityId))).join("");

  recordAccess(gate, "export_audit_log", {
    facilityId,
    details: { rowCount: entries.length, truncated },
  });

  const stamp = new Date().toISOString().slice(0, 10);
  return new Response(body, {
    headers: {
      "Content-Type": "text/csv; charset=utf-8",
      "Content-Disposition": `attachment; filename="audit-log-${stamp}.csv"`,
      // Read by the client BEFORE it saves the file, to warn that the range
      // needs narrowing rather than silently handing back an incomplete one.
      "X-Audit-Export-Truncated": truncated ? "true" : "false",
    },
  });
}

export const GET = withAudit("/api/admin/audit-log/export", GET_handler);
